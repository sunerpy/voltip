import { historyEntries } from "./fixtures/history";
import {
  ALWAYS_ON_DESKTOP_ONLY,
  MOCK_ALWAYS_ON_PAUSE_MS,
  MOCK_ASR_MS,
  MOCK_IN_MEMORY_MS,
  MOCK_OPUS_BYTES_PER_SECOND,
  MOCK_AUDIO_OUTPUTS,
  MOCK_EXPORT_DIR,
  MOCK_IMPORT_BUILTIN,
  MOCK_IMPORT_NO_KEY,
  MOCK_IMPORT_DIR,
  MOCK_IMPORT_EXTENSIONS,
  MOCK_IMPORT_FILE,
  MOCK_IMPORT_HISTORY_OFF,
  MOCK_IMPORT_PICK,
  MOCK_IMPORT_SEGMENT_MS,
  MOCK_IMPORT_SEGMENTS,
  MOCK_IMPORT_STEP_MS,
  MOCK_IMPORT_UNAVAILABLE,
  MOCK_PROCESS_ENTRY_GONE,
  MOCK_PROCESS_UNCONFIGURED,
  MOCK_AUDIO_DEVICES,
  MOCK_TAKEN_PORTS,
  MOCK_TEXT_MS,
  MOCK_TRIAL_BUSY,
  PHONE_TEXT_UNAVAILABLE,
  MOCK_AVAILABLE_VERSION,
  MOCK_CURRENT_VERSION,
  MOCK_UPDATE_CHECK_MS,
  MOCK_UPDATE_TICK_MS,
  MOCK_UPDATE_TICKS,
  PHONE_NOTHING_TO_INSTALL,
  MOCK_UPDATE_TOTAL_BYTES,
  MOCK_CLOSED_DONE_DWELL_MS,
  MOCK_DICTATION_DWELL_MS,
  MOCK_DICTATION_FAILED_DWELL_MS,
  MOCK_DICTATION_RAW,
  MOCK_DICTATION_TEXT,
  MOCK_COPY_MS,
  MOCK_EDIT_INSTRUCTION,
  MOCK_EDIT_TEXT,
  MOCK_EDIT_UNAVAILABLE,
  MOCK_EDIT_IN_TERMINAL,
  MOCK_NO_SELECTION,
  MOCK_EMPTY_STREAM_ERROR,
  MOCK_ENGINE_BUILTIN,
  MOCK_FINALIZE_MS,
  MOCK_HOTKEY_BACKEND,
  MOCK_HOME_ANSWER,
  MOCK_HOME_MS,
  MOCK_HOME_NAMES,
  MOCK_HOME_NAMES_MS,
  MOCK_HOME_PROBE_MS,
  MOCK_HOME_RAW,
  MOCK_HOME_VERSION,
  MOCK_LIVE_SCRIPT,
  MOCK_LIVE_STEP_MS,
  MOCK_METER_INTERVAL_MS,
  MOCK_MIC_READY_MS,
  MOCK_APP_ICONS,
  MOCK_MODEL_CATALOGUE,
  MOCK_MODEL_FILE,
  MOCK_MODEL_TICK_MS,
  MOCK_MODEL_TICKS,
  MOCK_MODELS_ROOT,
  MOCK_PROBE_MS,
  MOCK_PRESET_SAMPLES,
  MOCK_BUILTIN_SCENES,
  MOCK_PUBLIC_KEYS,
  MOCK_REFINE_FAILED,
  MOCK_REFINE_MS,
  MOCK_REMOTE_DENIED,
  MOCK_REMOTE_UNAVAILABLE,
  MOCK_WINDOW_CHANGED,
  MOCK_RETAKE_NOT_READY,
  MOCK_NO_SPEECH,
  MOCK_SCENE_MODE_NOT_READY,
  MOCK_STREAMING_MODEL_ID,
  MOCK_MEDICAL_MODEL_ID,
  MOCK_TERMS_FIRST,
  MOCK_TERMS_PAGES,
  mockSceneModeFallback,
  MockBackend as RealMockBackend,
  type MockBackendOptions,
  mockSameChord,
  SHARE_UNAVAILABLE,
  PRESET_TRY_UNCONFIGURED,
  mockLevel,
  desktopIdentity,
  desktopPeer,
  phoneIdentity,
  mockMirrorProfile,
  sampleDevices,
  sampleHistory,
  sampleSuggestionTakes,
  seededRandom,
  startOfLocalDay,
} from "./mock-backend";
import {
  DEFAULT_EXTRA_RECORDING_MS,
  DEFAULT_DONE_DWELL_MS,
  DEFAULT_MAX_MINUTES,
  BUILTIN_PRESETS,
  BUILTIN_SCENES,
  HISTORY_LIMIT,
  HISTORY_RECENT,
  MAX_EDIT_SELECTION_CHARS,
  MAX_PRESETS,
  type PresetsTryArgs,
  MAX_PHONE_TEXT_CHARS,
  type BacktestDraft,
  type DictionaryDraft,
  type EngineSettings,
  type HistoryEntry,
  type LearnNotice,
  type OutputMode,
  type ProviderId,
  type ServiceKind,
  MAX_BACKTEST_LIMIT,
  NIL_ID,
  type ReplacementRule,
  type RuleDraft,
  type SceneDraft,
  type LevelFrame,
  MAX_ACTIVATION_MS,
  MAX_IGNORED,
  type UiEvent,
  type UpdateStatus,
  defaultEngineSettings,
  defaultSettings,
  appIconsSchema,
  engineReady,
  providerStatus,
} from "./schema";
import { livePreviewText } from "./labels";

/** These tests were written for a stop that closes the microphone at once. A new install keeps
 *  recording `DEFAULT_EXTRA_RECORDING_MS` after the stop (docs/dictation.md §30.4): the tests of
 *  the extra recording ask for it, and one test below checks the default itself. */
class MockBackend extends RealMockBackend {
  constructor(options: MockBackendOptions = {}) {
    super({ ...options, settings: { extra_recording_ms: 0, ...options.settings } });
  }
}

function collect(backend: MockBackend) {
  const events: UiEvent[] = [];
  backend.on((e) => events.push(e));
  return events;
}

async function flush() {
  await Promise.resolve();
}

describe("MockBackend pairing (desktop role)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("walks idle → creating_session → waiting_for_peer with code, QR ticket and countdown", async () => {
    const backend = new MockBackend({ now: () => 1_700_000_000_000 });
    const events = collect(backend);
    await backend.invoke("pairing_start");
    expect(backend.peek().pairing.state).toEqual({ state: "creating_session" });
    vi.advanceTimersByTime(300);
    const snap = backend.peek().pairing;
    expect(snap.state).toEqual({ state: "waiting_for_peer" });
    expect(snap.code).toMatch(/^\d{3} \d{3}$/);
    expect(snap.ticket_uri).toMatch(/^voltip:\/\/pair\?v=1&s=[0-9a-f]{16}&t=[0-9a-f]{32}$/);
    expect(snap.remaining_secs).toBe(120);
    expect(snap.expires_at).toBe(1_700_000_000 + 120);
    vi.advanceTimersByTime(3000);
    expect(backend.peek().pairing.remaining_secs).toBe(117);
    expect(events.filter((e) => e.type === "pairing").length).toBeGreaterThanOrEqual(5);
    backend.destroy();
  });

  it("regression: countdown reaching zero yields `expired` with remaining_secs 0 and stops ticking", async () => {
    const backend = new MockBackend({ ttlSecs: 3 });
    await backend.invoke("pairing_start");
    vi.advanceTimersByTime(300);
    vi.advanceTimersByTime(3000);
    const snap = backend.peek().pairing;
    expect(snap.state).toEqual({ state: "expired" });
    expect(snap.remaining_secs).toBe(0);
    const count = backend.log.length;
    vi.advanceTimersByTime(5000);
    expect(backend.log.length).toBe(count);
    await backend.invoke("pairing_reset");
    expect(backend.peek().pairing.state).toEqual({ state: "idle" });
  });

  it("completes the full flow: peer joins, both confirm, device becomes trusted and online", async () => {
    const backend = new MockBackend({ now: () => 1_700_000_000_000 });
    const events = collect(backend);
    await backend.invoke("pairing_start");
    vi.advanceTimersByTime(300);
    backend.simulatePeerJoined();
    expect(backend.peek().pairing.state).toEqual({ state: "key_exchange" });
    vi.advanceTimersByTime(400);
    const verifying = backend.peek().pairing;
    expect(verifying.state).toEqual({ state: "awaiting_verification" });
    expect(verifying.safety_code?.words).toHaveLength(4);
    expect(verifying.safety_code?.fingerprint).toMatch(/^[0-9A-F:]{11} · [0-9A-F:]{11}$/);
    expect(verifying.peer?.name).toBe("Pixel 8");
    await backend.invoke("pairing_confirm");
    expect(backend.peek().pairing.local_confirmed).toBe(true);
    expect(backend.peek().pairing.state).toEqual({ state: "awaiting_verification" });
    backend.simulatePeerConfirmed();
    const done = backend.peek();
    expect(done.pairing.state).toEqual({ state: "trusted" });
    expect(done.devices).toHaveLength(1);
    expect(done.devices[0]?.connection).toEqual({ state: "online" });
    expect(done.devices[0]?.device.public_key).toBe(MOCK_PUBLIC_KEYS.phone);
    expect(done.devices[0]?.device.trusted_at).toBe(1_700_000_000);
    expect(events.some((e) => e.type === "trusted")).toBe(true);
    // A second pairing with the same phone replaces the record instead of duplicating it.
    await backend.invoke("pairing_start");
    vi.advanceTimersByTime(300);
    backend.simulatePeerJoined();
    vi.advanceTimersByTime(400);
    backend.simulatePeerConfirmed();
    await backend.invoke("pairing_confirm");
    expect(backend.peek().devices).toHaveLength(1);
  });

  it("auto-drives the peer when autoPeer is set", async () => {
    const backend = new MockBackend({ autoPeer: { joinAfterMs: 1000, confirmAfterMs: 500 } });
    await backend.invoke("pairing_start");
    vi.advanceTimersByTime(300 + 1000 + 400);
    expect(backend.peek().pairing.state).toEqual({ state: "awaiting_verification" });
    vi.advanceTimersByTime(500);
    expect(backend.peek().pairing.peer_confirmed).toBe(true);
    await backend.invoke("pairing_confirm");
    expect(backend.peek().pairing.state).toEqual({ state: "trusted" });
  });

  it("regression: rejection, cancel and peer-left end the session and ignore late confirmations", async () => {
    const backend = new MockBackend();
    await backend.invoke("pairing_start");
    vi.advanceTimersByTime(300);
    backend.simulatePeerJoined();
    vi.advanceTimersByTime(400);
    await backend.invoke("pairing_reject");
    expect(backend.peek().pairing.state).toEqual({ state: "rejected" });
    backend.simulatePeerConfirmed();
    await backend.invoke("pairing_confirm");
    expect(backend.peek().pairing.state).toEqual({ state: "rejected" });

    await backend.invoke("pairing_start");
    vi.advanceTimersByTime(300);
    await backend.invoke("pairing_cancel");
    expect(backend.peek().pairing.state).toEqual({
      state: "failed",
      reason: { kind: "cancelled" },
    });
    backend.simulatePeerJoined();
    expect(backend.peek().pairing.state.state).toBe("failed");

    await backend.invoke("pairing_start");
    vi.advanceTimersByTime(300);
    backend.simulatePeerLeft();
    expect(backend.peek().pairing.state).toEqual({
      state: "failed",
      reason: { kind: "peer_left" },
    });
    backend.simulatePeerRejected();
    expect(backend.peek().pairing.state).toEqual({ state: "rejected" });
    await backend.invoke("pairing_reset");
    backend.simulatePeerRejected();
    expect(backend.peek().pairing.state).toEqual({ state: "idle" });
  });
});

describe("MockBackend pairing (phone role)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("joins with a six-digit code and reaches verification with the desktop as peer", async () => {
    const backend = new MockBackend({ role: "phone" });
    expect(backend.peek().identity?.platform).toBe("android");
    await backend.invoke("pairing_join_code", { code: "483 921" });
    expect(backend.peek().pairing.state).toEqual({ state: "creating_session" });
    vi.advanceTimersByTime(300);
    expect(backend.peek().pairing.state).toEqual({ state: "key_exchange" });
    vi.advanceTimersByTime(400);
    expect(backend.peek().pairing.state).toEqual({ state: "awaiting_verification" });
    expect(backend.peek().pairing.peer).toEqual(desktopPeer());
    backend.simulatePeerConfirmed();
    await backend.invoke("pairing_confirm");
    expect(backend.peek().pairing.state).toEqual({ state: "trusted" });
    expect(backend.peek().devices[0]?.device.platform).toBe("windows");
  });

  it("rejects malformed or unexpected codes with a relay invalid_code failure", async () => {
    const backend = new MockBackend({ role: "phone", expectedCode: "111 222" });
    await backend.invoke("pairing_join_code", { code: "12" });
    expect(backend.peek().pairing.state).toEqual({
      state: "failed",
      reason: { kind: "relay", code: "invalid_code" },
    });
    await backend.invoke("pairing_join_code", { code: "333333" });
    expect(backend.peek().pairing.state).toEqual({
      state: "failed",
      reason: { kind: "relay", code: "invalid_code" },
    });
    await backend.invoke("pairing_join_code", { code: "111222" });
    expect(backend.peek().pairing.state).toEqual({ state: "creating_session" });
  });

  it("joins with a ticket URI and refuses foreign links", async () => {
    const backend = new MockBackend({
      role: "phone",
      autoPeer: { joinAfterMs: 0, confirmAfterMs: 100 },
    });
    await backend.invoke("pairing_join_ticket", { uri: "https://example.com/pair" });
    expect(backend.peek().pairing.state).toEqual({ state: "failed", reason: { kind: "protocol" } });
    await backend.invoke("pairing_join_ticket", { uri: "not a url" });
    expect(backend.peek().pairing.state).toEqual({ state: "failed", reason: { kind: "protocol" } });
    await backend.invoke("pairing_join_ticket", { uri: "voltip://pair?v=1&s=abcd&t=ef01" });
    vi.advanceTimersByTime(300 + 400 + 100);
    expect(backend.peek().pairing.peer_confirmed).toBe(true);
  });

  it("a scanned ticket has the computer confirm by itself; a typed code leaves both to confirm", async () => {
    const phone = new MockBackend({ role: "phone" });
    await phone.invoke("pairing_join_ticket", { uri: "voltip://pair?v=1&s=abcd&t=ef01" });
    vi.advanceTimersByTime(300 + 400);
    expect(phone.peek().pairing).toMatchObject({
      scanned: true,
      peer_confirmed: true,
      local_confirmed: false,
    });
    await phone.invoke("pairing_confirm");
    expect(phone.peek().pairing.state).toEqual({ state: "trusted" });

    const typed = new MockBackend({ role: "phone" });
    await typed.invoke("pairing_join_code", { code: "483921" });
    vi.advanceTimersByTime(300 + 400);
    expect(typed.peek().pairing).toMatchObject({ scanned: false, peer_confirmed: false });

    const desktop = new MockBackend();
    await desktop.invoke("pairing_start");
    vi.advanceTimersByTime(300);
    desktop.simulatePeerJoined(undefined, true);
    vi.advanceTimersByTime(400);
    expect(desktop.peek().pairing).toMatchObject({
      scanned: true,
      local_confirmed: true,
      peer_confirmed: false,
    });
    desktop.simulatePeerConfirmed();
    expect(desktop.peek().pairing.state).toEqual({ state: "trusted" });
  });
});

describe("MockBackend devices, relay, identity and messages", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("forgets, refreshes and renames", async () => {
    const backend = new MockBackend({ devices: sampleDevices(1_700_000_000) });
    const events = collect(backend);
    await backend.invoke("device_forget", { publicKey: MOCK_PUBLIC_KEYS.laptop });
    expect(backend.peek().devices.map((d) => d.device.name)).toEqual(["Pixel 8"]);
    await backend.invoke("devices_refresh");
    expect(events.filter((e) => e.type === "devices")).toHaveLength(2);
    await backend.invoke("device_rename", { name: "Studio" });
    expect(backend.peek().identity?.name).toBe("Studio");
  });

  it("switches syncing per phone and stops at five phones (docs/dictation.md §20.8)", async () => {
    const devices = sampleDevices(1_700_000_000);
    const backend = new MockBackend({ devices });
    await backend.invoke("device_sync_set", { publicKey: MOCK_PUBLIC_KEYS.phone, on: false });
    const off = backend.peek().devices.find((d) => d.device.public_key === MOCK_PUBLIC_KEYS.phone);
    expect([off?.device.sync, off?.device.sync_gen]).toEqual([false, 1]);
    await backend.invoke("device_sync_set", { publicKey: MOCK_PUBLIC_KEYS.phone, on: false });
    expect(
      backend.peek().devices.find((d) => d.device.public_key === MOCK_PUBLIC_KEYS.phone)?.device
        .sync_gen,
    ).toBe(1);
    // Five other phones sync already: the sixth cannot be switched on.
    const phone = devices[0];
    if (phone === undefined) throw new Error("sample phone");
    const others = Array.from({ length: 5 }, (_, i) => ({
      ...phone,
      device: { ...phone.device, public_key: `${i}`.repeat(64).slice(0, 64), name: `手机${i}` },
    }));
    const crowded = new MockBackend({ devices: [...devices, ...others] });
    await expect(
      crowded.invoke("device_sync_set", { publicKey: MOCK_PUBLIC_KEYS.phone, on: false }),
    ).resolves.toBeUndefined();
    await expect(
      crowded.invoke("device_sync_set", { publicKey: MOCK_PUBLIC_KEYS.phone, on: true }),
    ).rejects.toThrow("最多与 5 部手机同步");
    await expect(
      backend.invoke("device_sync_set", { publicKey: "f".repeat(64), on: true }),
    ).rejects.toThrow("未知设备");
  });

  it("answers a phone's copy of a computer (docs/dictation.md §20.8)", async () => {
    const history = sampleHistory(1_700_000_000_000);
    const first = history[0];
    if (first === undefined) throw new Error("sample history");
    const desktop = MOCK_PUBLIC_KEYS.laptop;
    const backend = new MockBackend({
      role: "phone",
      mirrors: [
        {
          view: { desktop, name: "MacBook Pro", state: "up_to_date", entries: history.length },
          history,
          profile: mockMirrorProfile(),
          shortened: [first.id],
        },
      ],
    });
    expect(backend.peek().mirrors.map((m) => m.name)).toEqual(["MacBook Pro"]);
    expect((await backend.mirrorHistoryQuery(desktop, { limit: 200 })).total).toBe(history.length);
    expect((await backend.mirrorHistoryQuery("0".repeat(64), { limit: 200 })).total).toBe(0);
    expect((await backend.mirrorHistoryEntry(desktop, first.id))?.shortened).toBe(true);
    expect(await backend.mirrorHistoryEntry(desktop, "missing")).toBeNull();
    expect((await backend.mirrorProfile(desktop))?.theme).toBe("light");
    const events = collect(backend);
    backend.simulateMirror({
      view: { desktop, name: "MacBook Pro", state: "revoked", entries: 0 },
      history: [],
      profile: null,
    });
    backend.simulateTooLarge([first.id]);
    expect(events.map((e) => e.type)).toEqual(["mirrors", "phone_outbox"]);
    expect(backend.peek().mirrors[0]?.state).toBe("revoked");
    expect(backend.peek().phone_outbox_too_large).toEqual([first.id]);
    expect(await backend.mirrorProfile(desktop)).toBeNull();
  });

  it("regression: identity change flags the device and never auto-trusts", () => {
    const backend = new MockBackend({ devices: sampleDevices(1_700_000_000) });
    const events = collect(backend);
    backend.simulateIdentityChanged(MOCK_PUBLIC_KEYS.phone, "FF:00:11:22 · 33:44:55:66");
    const row = backend.peek().devices.find((d) => d.device.public_key === MOCK_PUBLIC_KEYS.phone);
    expect(row?.connection).toEqual({
      state: "identity_changed",
      presented_fingerprint: "FF:00:11:22 · 33:44:55:66",
    });
    expect(row?.device.fingerprint).toBe(phoneIdentity().fingerprint);
    expect(events[0]?.type).toBe("identity_changed");
    backend.simulateIdentityChanged("deadbeef", "x");
    expect(events).toHaveLength(2);
  });

  it("tracks device connection changes and last_seen", () => {
    const backend = new MockBackend({
      devices: sampleDevices(1_700_000_000),
      now: () => 1_700_000_500_000,
    });
    backend.simulateDeviceConnection(MOCK_PUBLIC_KEYS.laptop, { state: "online" });
    const laptop = backend
      .peek()
      .devices.find((d) => d.device.public_key === MOCK_PUBLIC_KEYS.laptop);
    expect(laptop?.device.last_seen).toBe(1_700_000_500);
    backend.simulateDeviceConnection(MOCK_PUBLIC_KEYS.laptop, { state: "offline" });
    expect(backend.peek().devices[1]?.connection).toEqual({ state: "offline" });
  });

  it("regression: relay settings drive the link state and reconnect readouts", async () => {
    const backend = new MockBackend();
    await backend.invoke("settings_set_relay", { url: "wss://relay.example.test", enabled: true });
    expect(backend.peek().settings.relay_url).toBe("wss://relay.example.test");
    expect(backend.peek().relay).toEqual({
      endpoint: "wss://relay.example.test",
      source: "user",
      state: "connecting",
      attempts: 0,
    });
    vi.advanceTimersByTime(500);
    expect(backend.peek().relay.state).toBe("connected");
    backend.simulateRelay({ state: "reconnecting", attempts: 3 });
    expect(backend.peek().relay.attempts).toBe(3);
    await backend.invoke("settings_set_relay", { url: null, enabled: false });
    expect(backend.peek().settings.relay_url).toBeUndefined();
    expect(backend.peek().relay.state).toBe("disconnected");
  });

  it("sends messages to online devices, which answer nothing by themselves, and errors for offline ones", async () => {
    const backend = new MockBackend({ devices: sampleDevices(1_700_000_000) });
    const events = collect(backend);
    await backend.invoke("send_text", { publicKey: MOCK_PUBLIC_KEYS.phone, body: "hi" });
    vi.advanceTimersByTime(1000);
    expect(backend.textsSent).toEqual([{ publicKey: MOCK_PUBLIC_KEYS.phone, body: "hi" }]);
    expect(events).toEqual([]);
    await backend.invoke("send_text", { publicKey: MOCK_PUBLIC_KEYS.laptop, body: "hi" });
    expect(events.at(-1)?.type).toBe("error");
    backend.simulateMessage("abc", "manual");
    backend.simulateError("boom");
    expect(events.at(-1)).toEqual({ type: "error", message: "boom" });
  });

  it("regression: the hotkey setting is validated like the core does and lands in settings", async () => {
    const backend = new MockBackend();
    const events: string[] = [];
    backend.on((e) => {
      events.push(e.type === "error" ? `error:${e.message}` : e.type);
    });
    await backend.invoke("settings_set_hotkey", { hotkey: "Ctrl+Shift+D" });
    expect((await backend.getState()).settings.hotkey).toBe("Ctrl+Shift+D");
    for (const bad of ["Space", "Ctrl+Alt", "Ctrl+A+B", "Ctrl++A"]) {
      await backend.invoke("settings_set_hotkey", { hotkey: bad });
    }
    expect((await backend.getState()).settings.hotkey).toBe("Ctrl+Shift+D");
    expect(events.filter((e) => e.startsWith("error:hotkey"))).toHaveLength(4);
    expect(events.filter((e) => e === "settings")).toHaveLength(1);
    await flush();
  });

  it("regression: opening the recorder suspends the hotkey registration and closing it restores the saved chord", async () => {
    const backend = new MockBackend({ settings: { hotkey: "Ctrl+Shift+D" } });
    expect((await backend.getState()).hotkey).toMatchObject({
      registered: "Ctrl+Shift+D",
      capturing: false,
    });
    await backend.invoke("hotkey_capture", { active: true });
    const suspended = (await backend.getState()).hotkey;
    expect(suspended.capturing).toBe(true);
    expect(suspended.registered).toBeUndefined();
    await backend.invoke("hotkey_capture", { active: false });
    expect((await backend.getState()).hotkey).toMatchObject({
      registered: "Ctrl+Shift+D",
      capturing: false,
      backend: MOCK_HOTKEY_BACKEND,
    });
    // A shell-published status (what `Bridge::publish` does) folds into the same state.
    backend.publish({
      type: "hotkey",
      pressed: true,
      capturing: false,
      backend: "x",
      registered: "Ctrl+Shift+D",
    });
    expect((await backend.getState()).hotkey.pressed).toBe(true);
    await flush();
  });

  it("audioDevices lists the sample microphones with the default first and meter streams a deterministic level", async () => {
    vi.useFakeTimers();
    try {
      const backend = new MockBackend();
      const devices = await backend.audioDevices();
      expect(devices[0]?.is_default).toBe(true);
      expect(devices.map((d) => d.id)).toEqual(MOCK_AUDIO_DEVICES.map((d) => d.id));
      const frames: LevelFrame[] = [];
      const stop = await backend.meter(undefined, (f) => frames.push(f));
      expect(backend.activeMeters()).toBe(1);
      vi.advanceTimersByTime(MOCK_METER_INTERVAL_MS * 3 + 1);
      expect(frames.map((f) => f.seq)).toEqual([1, 2, 3]);
      expect(frames[0]).toMatchObject({ sample_rate_hz: 48_000, channels: 1, clipping: false });
      expect(frames.every((f) => f.rms_dbfs < 0 && f.peak_dbfs > f.rms_dbfs)).toBe(true);
      expect(mockLevel(7)).toEqual(mockLevel(7));
      stop();
      expect(backend.activeMeters()).toBe(0);
      vi.advanceTimersByTime(MOCK_METER_INTERVAL_MS * 3);
      expect(frames).toHaveLength(3);
      const stopSecond = await backend.meter(MOCK_AUDIO_DEVICES[1]?.id, (f) => frames.push(f));
      vi.advanceTimersByTime(MOCK_METER_INTERVAL_MS + 1);
      expect(frames.at(-1)?.channels).toBe(2);
      stopSecond();
      // A choice that is not connected meters the default input until it is back, as takes do
      // (the shell's `connected_or_default`).
      const stopUnplugged = await backend.meter("Blue Yeti", (f) => frames.push(f));
      vi.advanceTimersByTime(MOCK_METER_INTERVAL_MS + 1);
      expect(frames.at(-1)?.channels).toBe(devices[0]?.channels);
      stopUnplugged();
      // The levels of the takes: nothing between them.
      const takes: LevelFrame[] = [];
      const stopTakes = await backend.takeLevels((f) => takes.push(f));
      expect(backend.activeMeters()).toBe(1);
      vi.advanceTimersByTime(MOCK_METER_INTERVAL_MS * 3 + 1);
      expect(takes).toHaveLength(0);
      await backend.invoke("dictation_start");
      vi.advanceTimersByTime(MOCK_METER_INTERVAL_MS * 3 + 1);
      expect(takes.length).toBeGreaterThanOrEqual(3);
      await backend.invoke("dictation_cancel");
      const heard = takes.length;
      vi.advanceTimersByTime(MOCK_METER_INTERVAL_MS * 3);
      expect(takes).toHaveLength(heard);
      stopTakes();
      expect(backend.activeMeters()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("sets theme, exposes getState clones, unsubscribes listeners and rejects missing args", async () => {
    const backend = new MockBackend({ settings: { theme: "warm" } });
    const listener = vi.fn();
    const off = backend.on(listener);
    await backend.invoke("settings_set_theme", { theme: "graphite", followSystem: true });
    expect(listener).toHaveBeenCalledTimes(1);
    const state = await backend.getState();
    expect(state.settings).toMatchObject({ theme: "graphite", follow_system_theme: true });
    off();
    await backend.invoke("devices_refresh");
    expect(listener).toHaveBeenCalledTimes(1);
    // @ts-expect-error -- exercising the runtime guard against missing arguments.
    await expect(backend.invoke("pairing_join_code")).rejects.toThrow("missing command arguments");
    await flush();
  });

  it("rename without identity is a no-op and seededRandom is deterministic", async () => {
    const backend = new MockBackend();
    const events = collect(backend);
    const r1 = seededRandom(7);
    const r2 = seededRandom(7);
    expect(r1()).toBe(r2());
    expect(events).toHaveLength(0);
    await backend.invoke("pairing_confirm");
    expect(events).toHaveLength(0);
  });
});

describe("MockBackend dictation pipeline (docs/dictation.md §2)", () => {
  const T0 = 1_758_700_000_000;
  let clock = T0;
  beforeEach(() => {
    clock = T0;
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const tick = (ms: number) => {
    clock += ms;
    vi.advanceTimersByTime(ms);
  };

  it("docs/dictation.md §3.6: a turned-down clean-up keeps the raw text and says why, on the phase and in the history", async () => {
    const backend = new MockBackend({ now: () => clock, history: [] });
    backend.simulateRefineFailure("rate_limited");
    await backend.invoke("dictation_start");
    tick(MOCK_MIC_READY_MS + 3200);
    await backend.invoke("dictation_stop");
    tick(MOCK_ASR_MS);
    expect(backend.peek().dictation.phase).toMatchObject({
      phase: "processing",
      stage: "refining",
    });
    tick(MOCK_REFINE_MS);
    expect(backend.peek().dictation.phase).toMatchObject({
      phase: "done",
      text: MOCK_DICTATION_RAW,
      refined: false,
      refine_failure: "rate_limited",
      refine_error: MOCK_REFINE_FAILED,
    });
    const entry = backend.peek().history_recent[0];
    expect(entry).toMatchObject({
      refined: false,
      refine_failure: "rate_limited",
      refine_error: MOCK_REFINE_FAILED,
    });
    expect(entry?.refine_model).toBeUndefined();
    expect(entry?.preset).toBeUndefined();
  });

  it("docs/dictation.md §3.19: with no AI service set up a take that asked for the clean-up goes in as recognised", async () => {
    const backend = new MockBackend({ now: () => clock, history: [], builtinRefine: false });
    await backend.invoke("dictation_start");
    tick(MOCK_MIC_READY_MS + 3200);
    await backend.invoke("dictation_stop");
    tick(MOCK_ASR_MS);
    const { phase } = backend.peek().dictation;
    expect(phase).toMatchObject({
      phase: "done",
      text: MOCK_DICTATION_RAW,
      refined: false,
      refine_failure: "unconfigured",
    });
    expect(phase).not.toHaveProperty("refine_error");
    const entry = backend.peek().history_recent[0];
    expect(entry).toMatchObject({ refined: false, refine_failure: "unconfigured" });
    expect(entry).not.toHaveProperty("refine_error");
  });

  it("docs/dictation.md §3.12: an answer cut off at the output limit keeps the raw text and the service's words", async () => {
    const backend = new MockBackend({ now: () => clock, history: [] });
    backend.simulateRefineFailure("truncated");
    await backend.invoke("dictation_start");
    tick(MOCK_MIC_READY_MS + 3200);
    await backend.invoke("dictation_stop");
    tick(MOCK_ASR_MS + MOCK_REFINE_MS);
    expect(backend.peek().dictation.phase).toMatchObject({
      phase: "done",
      text: MOCK_DICTATION_RAW,
      refined: false,
      refine_failure: "truncated",
    });
    expect(backend.peek().history_recent[0]).toMatchObject({
      refined: false,
      refine_failure: "truncated",
      refine_error: MOCK_REFINE_FAILED,
    });
  });

  it("docs/dictation.md §14.3: another window in front copies the text, says so, and stays as long as a failure", async () => {
    // §28: with 识别结果卡片常驻 off the card leaves after its usual time.
    const backend = new MockBackend({
      now: () => clock,
      history: [],
      settings: { engines: { ...defaultEngineSettings(), result_cards_stay: false } },
    });
    const take = async () => {
      await backend.invoke("dictation_start");
      tick(MOCK_MIC_READY_MS + 3200);
      await backend.invoke("dictation_stop");
      tick(MOCK_ASR_MS + MOCK_REFINE_MS);
      return backend.peek().dictation.phase;
    };
    backend.simulateWindowSwitch(true);
    expect(await take()).toMatchObject({
      phase: "done",
      text: MOCK_DICTATION_TEXT,
      via: "clipboard",
      clipboard_code: "target_changed",
    });
    expect(backend.peek().history_recent[0]?.outcome).toEqual({
      kind: "clipboard",
      reason: MOCK_WINDOW_CHANGED,
      code: "target_changed",
    });
    tick(MOCK_DICTATION_DWELL_MS);
    expect(backend.peek().dictation.phase.phase).toBe("done");
    tick(MOCK_DICTATION_FAILED_DWELL_MS - MOCK_DICTATION_DWELL_MS);
    expect(backend.peek().dictation.phase.phase).toBe("idle");
    // 粘贴到当前窗口: the text goes where the person is now.
    await backend.invoke("settings_set_engines", {
      engines: { ...defaultEngineSettings(), switched_window: "paste_here" },
    });
    const here = await take();
    expect(here).toMatchObject({ phase: "done", via: "paste" });
    expect(here).not.toHaveProperty("clipboard_code");
    tick(MOCK_DICTATION_DWELL_MS);
    // 仅复制到剪贴板 copies anyway: nothing to say about the window.
    await backend.invoke("settings_set_engines", {
      engines: { ...defaultEngineSettings(), inject: "clipboard_only" },
    });
    const copied = await take();
    expect(copied).toMatchObject({ phase: "done", via: "clipboard" });
    expect(copied).not.toHaveProperty("clipboard_code");
    expect(backend.peek().history_recent[0]?.outcome).toEqual({
      kind: "inserted",
      via: "clipboard",
    });
    tick(MOCK_DICTATION_DWELL_MS);
    // The same window again: pasted.
    await backend.invoke("settings_set_engines", { engines: defaultEngineSettings() });
    backend.simulateWindowSwitch(false);
    expect(await take()).toMatchObject({ phase: "done", via: "paste" });
  });

  it("docs/dictation.md §21.7: 输出语言 is kept as a code and refused as the core refuses it", async () => {
    const backend = new MockBackend({ now: () => clock, history: [] });
    const events = collect(backend);
    await backend.invoke("settings_set_engines", {
      engines: { ...defaultEngineSettings(), output_language: "en" },
    });
    expect(backend.peek().settings.engines.output_language).toBe("en");
    for (const bad of ["auto", "en us"])
      await backend.invoke("settings_set_engines", {
        engines: { ...defaultEngineSettings(), output_language: bad },
      });
    const errors = events.flatMap((e) => (e.type === "error" ? [e.message] : []));
    expect(errors).toHaveLength(2);
    expect(errors[0]).toMatch(/^output_language: 输出语言「auto」无效/);
    expect(backend.peek().settings.engines.output_language).toBe("en");
  });

  it("regression (PR #272 review): a saved dwell outside the range is kept when another engine setting changes", async () => {
    // A settings file edited by hand loads as it is; every engine block the window saves carries
    // the number, so refusing it would refuse every other engine setting too. (The saved number
    // was 3000, outside the seven choices of the time; since 2026-12-02 the page takes 0.3–10 s.)
    const saved = { ...defaultEngineSettings(), done_dwell_ms: 20_000 };
    const backend = new MockBackend({
      now: () => clock,
      history: [],
      settings: { engines: saved },
    });
    const events = collect(backend);
    await backend.invoke("settings_set_engines", { engines: { ...saved, language: "en" } });
    expect(events.filter((e) => e.type === "error")).toEqual([]);
    expect(backend.peek().settings.engines).toMatchObject({
      language: "en",
      done_dwell_ms: 20_000,
    });
    await backend.invoke("settings_set_engines", { engines: { ...saved, done_dwell_ms: 1500 } });
    expect(events.filter((e) => e.type === "error")).toEqual([]);
    expect(backend.peek().settings.engines.done_dwell_ms).toBe(1500);
    await backend.invoke("settings_set_engines", { engines: { ...saved, done_dwell_ms: 2500 } });
    expect(events.filter((e) => e.type === "error")).toHaveLength(1);
    expect(backend.peek().settings.engines.done_dwell_ms).toBe(1500);
  });

  it("docs/dictation.md §2: by default the pill closes at once after a paste and 重新识别, and the take's end stays 1.5 s", async () => {
    const backend = new MockBackend({
      now: () => clock,
      history: [],
      audioCache: [
        { id: "r1", at_ms: T0, duration_ms: 3000, bytes: 96_044, status: { kind: "cancelled" } },
      ],
    });
    expect(backend.peek().settings.engines.done_dwell_ms).toBe(0);
    await backend.invoke("dictation_start");
    tick(MOCK_MIC_READY_MS + 3200);
    await backend.invoke("dictation_stop");
    tick(MOCK_ASR_MS + MOCK_REFINE_MS);
    expect(backend.peek().dictation.phase).toMatchObject({
      phase: "done",
      via: "paste",
      closes: true,
    });
    tick(MOCK_CLOSED_DONE_DWELL_MS - 1);
    expect(backend.peek().dictation.phase.phase).toBe("done");
    tick(1);
    expect(backend.peek().dictation.phase.phase).toBe("idle");

    await backend.invoke("audio_retake", { id: "r1" });
    tick(MOCK_ASR_MS + MOCK_REFINE_MS);
    expect(backend.peek().dictation.phase).toMatchObject({
      phase: "done",
      via: "clipboard",
      closes: true,
    });
    tick(MOCK_CLOSED_DONE_DWELL_MS);
    expect(backend.peek().dictation.phase.phase).toBe("idle");

    // A take whose window changed is a result card: it keeps its own dwell and the pill.
    backend.simulateWindowSwitch(true);
    await backend.invoke("settings_set_engines", {
      engines: { ...defaultEngineSettings(), result_cards_stay: false },
    });
    await backend.invoke("dictation_start");
    tick(MOCK_MIC_READY_MS + 3200);
    await backend.invoke("dictation_stop");
    tick(MOCK_ASR_MS + MOCK_REFINE_MS);
    const card = backend.peek().dictation.phase;
    expect(card).toMatchObject({ phase: "done", clipboard_code: "target_changed" });
    expect(card).not.toHaveProperty("closes");
    tick(MOCK_DICTATION_FAILED_DWELL_MS - 1);
    expect(backend.peek().dictation.phase.phase).toBe("done");
    tick(1);
    expect(backend.peek().dictation.phase.phase).toBe("idle");
  });

  it("docs/dictation.md §2: 写入后保留提示 keeps a paste and 重新识别 0.3–2 s, takes only 0 or that range, and leaves a cancel alone", async () => {
    const backend = new MockBackend({
      now: () => clock,
      history: [],
      audioCache: [
        { id: "r1", at_ms: T0, duration_ms: 3000, bytes: 96_044, status: { kind: "cancelled" } },
      ],
    });
    const events = collect(backend);
    for (const ms of [1, 100, 299, 2001, 10_000]) {
      await backend.invoke("settings_set_engines", {
        engines: { ...defaultEngineSettings(), done_dwell_ms: ms },
      });
    }
    expect(events).toEqual(
      Array.from({ length: 5 }, () => ({
        type: "error",
        message: "done_dwell_ms: 写入后保留提示的时长须为 0 或 300–2000 毫秒",
      })),
    );
    expect(backend.peek().settings.engines.done_dwell_ms).toBe(DEFAULT_DONE_DWELL_MS);
    for (const ms of [300, 2000, 0]) {
      await backend.invoke("settings_set_engines", {
        engines: { ...defaultEngineSettings(), done_dwell_ms: ms },
      });
      expect(events.filter((e) => e.type === "error")).toHaveLength(5);
      expect(backend.peek().settings.engines.done_dwell_ms).toBe(ms);
    }

    await backend.invoke("settings_set_engines", {
      engines: { ...defaultEngineSettings(), done_dwell_ms: 500 },
    });
    await backend.invoke("dictation_start");
    tick(MOCK_MIC_READY_MS + 3200);
    await backend.invoke("dictation_stop");
    tick(MOCK_ASR_MS + MOCK_REFINE_MS);
    expect(backend.peek().dictation.phase).toMatchObject({ phase: "done", via: "paste" });
    expect(backend.peek().dictation.phase).not.toHaveProperty("closes");
    tick(499);
    expect(backend.peek().dictation.phase.phase).toBe("done");
    tick(1);
    expect(backend.peek().dictation.phase.phase).toBe("idle");

    // 重新识别 copies on purpose, so it stays the same time; without the clean-up it ends after
    // the recognition.
    await backend.invoke("settings_set_engines", {
      engines: { ...defaultEngineSettings(), refine_enabled: false, done_dwell_ms: 500 },
    });
    await backend.invoke("audio_retake", { id: "r1" });
    tick(MOCK_ASR_MS);
    expect(backend.peek().dictation.phase).toMatchObject({ phase: "done", via: "clipboard" });
    tick(499);
    expect(backend.peek().dictation.phase.phase).toBe("done");
    tick(1);
    expect(backend.peek().dictation.phase.phase).toBe("idle");

    // A cancel keeps its usual time.
    await backend.invoke("dictation_start");
    tick(MOCK_MIC_READY_MS);
    await backend.invoke("dictation_cancel");
    tick(MOCK_DICTATION_DWELL_MS - 1);
    expect(backend.peek().dictation.phase.phase).toBe("cancelled");
    tick(1);
    expect(backend.peek().dictation.phase.phase).toBe("idle");
  });

  it("regression: a take that says why it was not polished leaves like any paste, as in the core (§2, §3.6)", async () => {
    const backend = new MockBackend({ now: () => clock, history: [] });
    const take = async () => {
      await backend.invoke("dictation_start");
      tick(MOCK_MIC_READY_MS + 3200);
      await backend.invoke("dictation_stop");
      tick(MOCK_ASR_MS + MOCK_REFINE_MS);
      expect(backend.peek().dictation.phase).toMatchObject({ phase: "done", refined: false });
    };
    const staysFor = (ms: number) => {
      tick(ms - 1);
      expect(backend.peek().dictation.phase.phase).toBe("done");
      tick(1);
      expect(backend.peek().dictation.phase.phase).toBe("idle");
    };
    for (const failure of ["rate_limited", "quota"] as const) {
      backend.simulateRefineFailure(failure);
      await take();
      expect(backend.peek().dictation.phase).toMatchObject({
        refine_failure: failure,
        closes: true,
      });
      expect(backend.peek().history_recent[0]).toMatchObject({ refine_failure: failure });
      staysFor(MOCK_CLOSED_DONE_DWELL_MS);
    }
    // With 写入后保留提示 on, the time of the user's own.
    await backend.invoke("settings_set_engines", {
      engines: { ...defaultEngineSettings(), done_dwell_ms: 2000 },
    });
    await take();
    expect(backend.peek().dictation.phase).not.toHaveProperty("closes");
    staysFor(2000);
  });

  it("regression: with no AI service set up the first take of a run leaves like any paste too (§2, §3.19)", async () => {
    const backend = new MockBackend({ now: () => clock, history: [], builtinRefine: false });
    for (let i = 0; i < 2; i += 1) {
      await backend.invoke("dictation_start");
      tick(MOCK_MIC_READY_MS + 3200);
      await backend.invoke("dictation_stop");
      tick(MOCK_ASR_MS);
      expect(backend.peek().dictation.phase).toMatchObject({
        phase: "done",
        refine_failure: "unconfigured",
        closes: true,
      });
      tick(MOCK_CLOSED_DONE_DWELL_MS - 1);
      expect(backend.peek().dictation.phase.phase).toBe("done");
      tick(1);
      expect(backend.peek().dictation.phase.phase).toBe("idle");
    }
  });

  it("regression: 开始听写 starts a real session and shows the phase; 停止 finishes with the inserted text", async () => {
    const backend = new MockBackend({ now: () => clock, history: [] });
    const events = collect(backend);
    expect(backend.peek().dictation).toEqual({
      session: 0,
      phase: { phase: "idle" },
      kind: "dictation",
    });
    await backend.invoke("dictation_start");
    // The device has not delivered samples yet; the timer is re-based once it has (§11).
    // docs/dictation.md §22: a take on this computer names what it records.
    expect(backend.peek().dictation).toEqual({
      session: 1,
      phase: { phase: "listening", started_at: T0, ready: false, locked: false },
      kind: "dictation",
      source: "microphone",
    });
    tick(MOCK_MIC_READY_MS);
    expect(backend.peek().dictation).toEqual({
      session: 1,
      phase: { phase: "listening", started_at: T0 + MOCK_MIC_READY_MS, ready: true, locked: false },
      kind: "dictation",
      source: "microphone",
    });
    tick(3200);
    await backend.invoke("dictation_stop");
    expect(backend.peek().dictation.phase).toEqual({
      phase: "processing",
      stage: "transcribing",
      started_at: T0 + MOCK_MIC_READY_MS + 3200,
      stage_started_at: T0 + MOCK_MIC_READY_MS + 3200,
    });
    tick(MOCK_ASR_MS);
    // Like the core: the run keeps its start, the step clock restarts (user feedback 2026-09-29).
    expect(backend.peek().dictation.phase).toMatchObject({
      started_at: T0 + MOCK_MIC_READY_MS + 3200,
      stage_started_at: T0 + MOCK_MIC_READY_MS + 3200 + MOCK_ASR_MS,
    });
    expect(backend.peek().dictation.phase).toMatchObject({
      phase: "processing",
      stage: "refining",
    });
    tick(MOCK_REFINE_MS);
    const done = backend.peek().dictation.phase;
    expect(done).toEqual({
      phase: "done",
      text: MOCK_DICTATION_TEXT,
      raw_text: MOCK_DICTATION_RAW,
      chars: MOCK_DICTATION_TEXT.length,
      via: "paste",
      refined: true,
      duration_ms: 3200,
      asr_ms: MOCK_ASR_MS,
      refine_ms: MOCK_REFINE_MS,
      mode: "whole_take",
      // docs/dictation.md §30.1: from the press; the device opens at once, delivers after
      // MOCK_MIC_READY_MS, and the stop comes 3.2 s later with no extra recording.
      timing: {
        pressed_at: T0,
        device_open_ms: 0,
        first_audio_ms: MOCK_MIC_READY_MS,
        released_ms: MOCK_MIC_READY_MS + 3200,
        tail_ms: 0,
        asr_ms: MOCK_ASR_MS,
        refine_ms: MOCK_REFINE_MS,
        insert_ms: 0,
        done_ms: MOCK_MIC_READY_MS + 3200 + MOCK_ASR_MS + MOCK_REFINE_MS,
      },
      // docs/dictation.md §2: by default the pill closes at once.
      closes: true,
    });
    expect(backend.peek().history_recent[0]?.timing).toEqual(
      done.phase === "done" ? done.timing : undefined,
    );
    // The history row lands before the done phase so a UI reading both sees them together.
    const history = backend.peek().history_recent;
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({
      text: MOCK_DICTATION_TEXT,
      raw_text: MOCK_DICTATION_RAW,
      refined: true,
      asr_model: MOCK_ENGINE_BUILTIN.asr_model,
      refine_model: MOCK_ENGINE_BUILTIN.refine_model,
      duration_ms: 3200,
      outcome: { kind: "inserted", via: "paste" },
      starred: false,
    });
    expect(history[0]?.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    const order = events.map((e) => e.type);
    expect(order.indexOf("history")).toBeLessThan(order.lastIndexOf("dictation"));
    tick(MOCK_DICTATION_DWELL_MS);
    expect(backend.peek().dictation).toEqual({
      session: 1,
      phase: { phase: "idle" },
      kind: "dictation",
    });
    backend.destroy();
  });

  it("names what a take records and counts a long take's segments while it runs (docs/dictation.md §22); a phone's take records nothing here", async () => {
    const backend = new MockBackend({ now: () => clock, history: [] });
    backend.simulateLongTakeProgress(1, 2);
    expect(backend.peek().dictation).toEqual({
      session: 0,
      phase: { phase: "idle" },
      kind: "dictation",
    });
    await backend.invoke("settings_set_recording", {
      recording: {
        source: "system",
        output_device: null,
        max_minutes: 60,
        echo_cancel: true,
        ready_sound: "off",
      },
    });
    await backend.invoke("dictation_start");
    tick(MOCK_MIC_READY_MS);
    expect(backend.peek().dictation.source).toBe("system");
    expect(backend.peek().dictation.segments).toBeUndefined();
    backend.simulateLongTakeProgress(3, 4);
    expect(backend.peek().dictation.segments).toEqual({ done: 3, total: 4 });
    await backend.invoke("dictation_stop");
    backend.simulateLongTakeProgress(4, 5);
    expect(backend.peek().dictation).toMatchObject({
      phase: { phase: "processing", stage: "transcribing" },
      source: "system",
      segments: { done: 4, total: 5 },
    });
    tick(MOCK_ASR_MS);
    tick(MOCK_REFINE_MS);
    // The count ends with the take; the source stays until the pill goes back to idle.
    expect(backend.peek().dictation.phase.phase).toBe("done");
    expect(backend.peek().dictation.segments).toBeUndefined();
    expect(backend.peek().dictation.source).toBe("system");
    backend.simulateLongTakeProgress(5, 5);
    expect(backend.peek().dictation.segments).toBeUndefined();
    tick(MOCK_DICTATION_DWELL_MS);
    expect(backend.peek().dictation).toEqual({
      session: 1,
      phase: { phase: "idle" },
      kind: "dictation",
    });
    backend.simulatePhoneTake("Pixel 8");
    expect(backend.peek().dictation.remote).toBe("Pixel 8");
    expect(backend.peek().dictation.source).toBeUndefined();
    backend.destroy();
  });

  it("answers audio_outputs like the shells: the computer's sound on two outputs here, none on the phone, or what a test sets (docs/dictation.md §22)", async () => {
    const desktop = await new MockBackend().audioOutputs();
    expect(desktop).toEqual({
      system_audio: { state: "available" },
      devices: [...MOCK_AUDIO_OUTPUTS],
    });
    desktop.devices.pop();
    expect((await new MockBackend().audioOutputs()).devices).toHaveLength(2);
    expect(await new MockBackend({ role: "phone" }).audioOutputs()).toEqual({
      system_audio: { state: "unsupported" },
      devices: [],
    });
    const old = { system_audio: { state: "macos_too_old" as const, version: "14.5" }, devices: [] };
    expect(await new MockBackend({ audioOutputs: old }).audioOutputs()).toEqual(old);
  });

  it("processes an entry like the core: parts at MOCK_REFINE_MS, 要点整理's summary, the result stored; a cancel or a missing entry stores nothing; exports answer like the shell (docs/dictation.md §22)", async () => {
    const text = "今天的会议讨论了三件事。".repeat(300);
    const long: HistoryEntry = {
      id: "long",
      at_ms: T0,
      raw_text: text,
      text,
      refined: false,
      asr_model: "m",
      duration_ms: 600_000,
      asr_ms: 1,
      outcome: { kind: "inserted", via: "paste" },
      starred: false,
      mode: "whole_take",
      kind: "dictation",
      segments: [{ text: "第一段。", start_ms: 0, end_ms: 1000 }],
    };
    const backend = new MockBackend({ now: () => clock, history: [long] });
    const events = collect(backend);
    const answers = () => events.flatMap((e) => (e.type === "history_process" ? [e.state] : []));
    await backend.invoke("history_process", { requestId: 1, id: "long", preset: "notes" });
    expect(answers()).toEqual([{ state: "running", done: 0, total: 4 }]);
    tick(MOCK_REFINE_MS * 4);
    const done = answers().at(-1);
    expect(answers().map((a) => a.state)).toEqual([
      "running",
      "running",
      "running",
      "running",
      "done",
    ]);
    expect(done).toMatchObject({
      state: "done",
      processed: { preset: { id: "notes" }, at_ms: clock },
    });
    expect(backend.peek().history_recent[0]?.processed).toEqual(
      done?.state === "done" ? done.processed : null,
    );
    await backend.invoke("history_process", { requestId: 2, id: "long", preset: "formal" });
    await backend.invoke("history_process_cancel", { requestId: 2 });
    await backend.invoke("history_process_cancel", { requestId: 99 });
    tick(MOCK_REFINE_MS * 5);
    expect(answers().at(-1)).toEqual({ state: "cancelled" });
    expect(backend.peek().history_recent[0]?.processed?.preset.id).toBe("notes");
    await backend.invoke("history_process", { requestId: 3, id: "gone", preset: "notes" });
    expect(answers().at(-1)).toEqual({ state: "failed", reason: MOCK_PROCESS_ENTRY_GONE });
    // Deleted while it ran.
    await backend.invoke("history_process", { requestId: 4, id: "long", preset: "proofread" });
    await backend.invoke("history_delete", { id: "long" });
    tick(MOCK_REFINE_MS * 3);
    expect(answers().at(-1)).toEqual({ state: "failed", reason: MOCK_PROCESS_ENTRY_GONE });
    const unconfigured = new MockBackend({ history: [long], builtIn: {} });
    const their = collect(unconfigured);
    await unconfigured.invoke("history_process", { requestId: 5, id: "long", preset: "notes" });
    expect(their.at(-1)).toMatchObject({
      type: "history_process",
      state: { state: "failed", reason: MOCK_PROCESS_UNCONFIGURED },
    });
    expect(await unconfigured.historyExport("long", "srt", "a")).toEqual({
      kind: "saved",
      path: `${MOCK_EXPORT_DIR}/a.srt`,
    });
    expect(await unconfigured.historyExport("long", "txt", "b")).toEqual({
      kind: "saved",
      path: `${MOCK_EXPORT_DIR}/b.txt`,
    });
    expect(unconfigured.exports).toEqual([
      { id: "long", format: "srt", fileName: "a" },
      { id: "long", format: "txt", fileName: "b" },
    ]);
    expect(await unconfigured.historyExport("none", "txt", "c")).toMatchObject({
      kind: "failed",
      code: "gone",
    });
    const plain = new MockBackend({ history: [{ ...long, segments: undefined }] });
    expect(await plain.historyExport("long", "srt", "d")).toMatchObject({
      kind: "failed",
      code: "empty",
    });
    // The phone hands an export to the share sheet (user decision 2026-10-01: the phone has the
    // desktop's history; it refused exports before).
    const phone = new MockBackend({ role: "phone", history: [long] });
    expect(await phone.historyExport("long", "srt", "e")).toEqual({ kind: "shared" });
    expect(phone.exports).toEqual([{ id: "long", format: "srt", fileName: "e" }]);
    expect(await phone.historyExport("none", "txt", "f")).toMatchObject({ code: "gone" });
    phone.destroy();
    backend.destroy();
  });

  it("skips the refine stage and pastes the raw text when refine is off; clipboard_only reports via clipboard", async () => {
    const backend = new MockBackend({ now: () => clock, history: [] });
    await backend.invoke("settings_set_engines", {
      engines: { ...defaultEngineSettings(), refine_enabled: false, inject: "clipboard_only" },
    });
    expect(backend.peek().engines).toMatchObject({
      refine_enabled: false,
      inject: "clipboard_only",
    });
    await backend.invoke("dictation_start");
    tick(MOCK_MIC_READY_MS);
    tick(1000);
    await backend.invoke("dictation_stop");
    tick(MOCK_ASR_MS);
    expect(backend.peek().dictation.phase).toEqual({
      phase: "done",
      text: MOCK_DICTATION_RAW,
      raw_text: MOCK_DICTATION_RAW,
      chars: MOCK_DICTATION_RAW.length,
      via: "clipboard",
      refined: false,
      duration_ms: 1000,
      asr_ms: MOCK_ASR_MS,
      mode: "whole_take",
      timing: expect.objectContaining({
        released_ms: MOCK_MIC_READY_MS + 1000,
        asr_ms: MOCK_ASR_MS,
      }),
      closes: true,
    });
    expect(backend.peek().history_recent[0]).toMatchObject({
      refined: false,
      outcome: { kind: "inserted", via: "clipboard" },
    });
    expect(backend.peek().history_recent[0]?.timing?.refine_ms).toBeUndefined();
    expect(backend.peek().history_recent[0]?.refine_model).toBeUndefined();
    backend.destroy();
  });

  it("cancel discards the recording, a new start interrupts the dwell, stop/cancel while idle are no-ops", async () => {
    const backend = new MockBackend({ now: () => clock, history: [] });
    await backend.invoke("dictation_stop");
    await backend.invoke("dictation_cancel");
    expect(backend.log).toHaveLength(0);
    await backend.invoke("dictation_start");
    tick(500);
    await backend.invoke("dictation_cancel");
    expect(backend.peek().dictation).toEqual({
      session: 1,
      phase: { phase: "cancelled", injected_chars: 0 },
      kind: "dictation",
      source: "microphone",
    });
    expect(backend.peek().history_recent).toEqual([]);
    tick(1000);
    // Starting again mid-dwell moves straight to listening on a new session.
    await backend.invoke("dictation_start");
    expect(backend.peek().dictation).toEqual({
      session: 2,
      phase: { phase: "listening", started_at: T0 + 1500, ready: false, locked: false },
      kind: "dictation",
      source: "microphone",
    });
    tick(MOCK_MIC_READY_MS);
    tick(MOCK_DICTATION_DWELL_MS - MOCK_MIC_READY_MS);
    // The old dwell timer was cancelled: still listening, and the device is ready by now.
    expect(backend.peek().dictation.phase).toEqual({
      phase: "listening",
      started_at: T0 + 1500 + MOCK_MIC_READY_MS,
      ready: true,
      locked: false,
    });
    // Cancelling during processing also discards the run and writes no history.
    await backend.invoke("dictation_stop");
    tick(100);
    await backend.invoke("dictation_cancel");
    expect(backend.peek().dictation.phase).toEqual({ phase: "cancelled", injected_chars: 0 });
    tick(MOCK_ASR_MS + MOCK_REFINE_MS + MOCK_DICTATION_DWELL_MS);
    expect(backend.peek().history_recent).toEqual([]);
    expect(backend.peek().dictation.phase).toEqual({ phase: "idle" });
    backend.destroy();
  });

  it("simulateDictationFailed reports the failure and dwells longer when the text was kept on the clipboard", async () => {
    // §28: with 识别结果卡片常驻 off the card leaves after its usual time.
    const backend = new MockBackend({
      now: () => clock,
      history: [],
      settings: { engines: { ...defaultEngineSettings(), result_cards_stay: false } },
    });
    await backend.invoke("dictation_start");
    backend.simulateDictationFailed("没有听到声音");
    expect(backend.peek().dictation.phase).toEqual({ phase: "failed", message: "没有听到声音" });
    tick(MOCK_DICTATION_DWELL_MS);
    expect(backend.peek().dictation.phase).toEqual({ phase: "idle" });
    await backend.invoke("dictation_start");
    backend.simulateDictationFailed("粘贴超时", "kept text");
    expect(backend.peek().dictation.phase).toEqual({
      phase: "failed",
      message: "粘贴超时",
      text: "kept text",
    });
    tick(MOCK_DICTATION_DWELL_MS);
    expect(backend.peek().dictation.phase.phase).toBe("failed");
    tick(MOCK_DICTATION_FAILED_DWELL_MS - MOCK_DICTATION_DWELL_MS);
    expect(backend.peek().dictation.phase).toEqual({ phase: "idle" });
    backend.destroy();
  });

  it("docs/dictation.md §14.9: a paste the system did not allow copies the text, says why, and stays as long as a failure", async () => {
    const backend = new MockBackend({
      now: () => clock,
      history: [],
      settings: { engines: { ...defaultEngineSettings(), result_cards_stay: false } },
    });
    const take = async () => {
      await backend.invoke("dictation_start");
      tick(MOCK_MIC_READY_MS + 3200);
      await backend.invoke("dictation_stop");
      tick(MOCK_ASR_MS + MOCK_REFINE_MS);
      return backend.peek().dictation.phase;
    };
    backend.simulatePasteRefused(true);
    expect(await take()).toMatchObject({
      phase: "done",
      text: MOCK_DICTATION_TEXT,
      via: "clipboard",
      clipboard_code: "remote_denied",
    });
    expect(backend.peek().history_recent[0]?.outcome).toEqual({
      kind: "clipboard",
      reason: MOCK_REMOTE_DENIED,
      code: "remote_denied",
    });
    tick(MOCK_DICTATION_DWELL_MS);
    expect(backend.peek().dictation.phase.phase).toBe("done");
    tick(MOCK_DICTATION_FAILED_DWELL_MS - MOCK_DICTATION_DWELL_MS);
    expect(backend.peek().dictation.phase.phase).toBe("idle");
    // 仅复制到剪贴板 presses no keys: nothing is asked, nothing refused.
    await backend.invoke("settings_set_engines", {
      engines: { ...defaultEngineSettings(), inject: "clipboard_only" },
    });
    const copied = await take();
    expect(copied).toMatchObject({ phase: "done", via: "clipboard" });
    expect(copied).not.toHaveProperty("clipboard_code");
    tick(MOCK_DICTATION_DWELL_MS);
    // Allowed again: pasted, as usual.
    backend.simulatePasteRefused(false);
    await backend.invoke("settings_set_engines", { engines: defaultEngineSettings() });
    const pasted = await take();
    expect(pasted).toMatchObject({ phase: "done", via: "paste" });
    expect(pasted).not.toHaveProperty("clipboard_code");
    backend.destroy();
  });

  it("docs/dictation.md §14.9: a paste GNOME's portal could not take copies the text, says why, and stays as long as a failure", async () => {
    const backend = new MockBackend({
      now: () => clock,
      history: [],
      settings: { engines: { ...defaultEngineSettings(), result_cards_stay: false } },
    });
    const take = async () => {
      await backend.invoke("dictation_start");
      tick(MOCK_MIC_READY_MS + 3200);
      await backend.invoke("dictation_stop");
      tick(MOCK_ASR_MS + MOCK_REFINE_MS);
      return backend.peek().dictation.phase;
    };
    backend.simulatePortalUnavailable(true);
    expect(await take()).toMatchObject({
      phase: "done",
      text: MOCK_DICTATION_TEXT,
      via: "clipboard",
      clipboard_code: "remote_unavailable",
    });
    expect(backend.peek().history_recent[0]?.outcome).toEqual({
      kind: "clipboard",
      reason: MOCK_REMOTE_UNAVAILABLE,
      code: "remote_unavailable",
    });
    tick(MOCK_DICTATION_DWELL_MS);
    expect(backend.peek().dictation.phase.phase).toBe("done");
    tick(MOCK_DICTATION_FAILED_DWELL_MS - MOCK_DICTATION_DWELL_MS);
    expect(backend.peek().dictation.phase.phase).toBe("idle");
    // A refusal is the refusal: the user's answer comes first.
    backend.simulatePasteRefused(true);
    expect(await take()).toMatchObject({ via: "clipboard", clipboard_code: "remote_denied" });
    tick(MOCK_DICTATION_FAILED_DWELL_MS);
    backend.simulatePasteRefused(false);
    // 仅复制到剪贴板 presses no keys: the portal is not used.
    await backend.invoke("settings_set_engines", {
      engines: { ...defaultEngineSettings(), inject: "clipboard_only" },
    });
    const copied = await take();
    expect(copied).toMatchObject({ phase: "done", via: "clipboard" });
    expect(copied).not.toHaveProperty("clipboard_code");
    tick(MOCK_DICTATION_DWELL_MS);
    // The portal works again: pasted, as usual.
    backend.simulatePortalUnavailable(false);
    await backend.invoke("settings_set_engines", { engines: defaultEngineSettings() });
    const pasted = await take();
    expect(pasted).toMatchObject({ phase: "done", via: "paste" });
    expect(pasted).not.toHaveProperty("clipboard_code");
    backend.destroy();
  });

  it("docs/dictation.md §28: result cards stay until 关闭 or the next take; off, they leave after their usual time", async () => {
    const backend = new MockBackend({ now: () => clock, history: [] });
    const take = async () => {
      await backend.invoke("dictation_start");
      tick(MOCK_MIC_READY_MS + 3200);
      await backend.invoke("dictation_stop");
      tick(MOCK_ASR_MS + MOCK_REFINE_MS);
      return backend.peek().dictation.phase;
    };
    backend.simulateWindowSwitch(true);
    expect(await take()).toMatchObject({ phase: "done", clipboard_code: "target_changed" });
    tick(MOCK_DICTATION_FAILED_DWELL_MS * 10);
    expect(backend.peek().dictation.phase.phase).toBe("done");
    await backend.invoke("dictation_dismiss", { session: backend.peek().dictation.session });
    expect(backend.peek().dictation.phase).toEqual({ phase: "idle" });
    // A failure that kept its text stays too, and the next take replaces it.
    await backend.invoke("dictation_start");
    backend.simulateDictationFailed("粘贴超时", "kept text");
    tick(MOCK_DICTATION_FAILED_DWELL_MS * 10);
    expect(backend.peek().dictation.phase.phase).toBe("failed");
    await backend.invoke("dictation_start");
    expect(backend.peek().dictation.phase.phase).toBe("listening");
    // Dismissing a take under way changes nothing.
    await backend.invoke("dictation_dismiss", { session: backend.peek().dictation.session });
    expect(backend.peek().dictation.phase.phase).toBe("listening");
    // Switched off while a card stays: it leaves after its usual time from that moment.
    backend.simulateDictationFailed("粘贴超时", "kept text");
    tick(MOCK_DICTATION_FAILED_DWELL_MS * 10);
    await backend.invoke("settings_set_engines", {
      engines: { ...defaultEngineSettings(), result_cards_stay: false },
    });
    tick(MOCK_DICTATION_FAILED_DWELL_MS - 1);
    expect(backend.peek().dictation.phase.phase).toBe("failed");
    tick(1);
    expect(backend.peek().dictation.phase).toEqual({ phase: "idle" });
    // A failure without text or a kept recording is no card.
    await backend.invoke("settings_set_engines", { engines: defaultEngineSettings() });
    await backend.invoke("dictation_start");
    backend.simulateDictationFailed("识别失败");
    tick(MOCK_DICTATION_DWELL_MS);
    expect(backend.peek().dictation.phase).toEqual({ phase: "idle" });
    backend.destroy();
  });

  it("regression: a dismiss for an earlier take leaves the next take's card", async () => {
    // docs/dictation.md §28.4: 关闭 and a 粘贴 that went in name the take whose card it was; one
    // that arrives after the next take has put up its own card changes nothing.
    const backend = new MockBackend({ now: () => clock, history: [] });
    await backend.invoke("dictation_start");
    backend.simulateDictationFailed("粘贴超时", "first");
    const first = backend.peek().dictation.session;
    await backend.invoke("dictation_start");
    backend.simulateDictationFailed("粘贴超时", "second");
    expect(backend.peek().dictation.session).toBe(first + 1);
    await backend.invoke("dictation_dismiss", { session: first });
    expect(backend.peek().dictation.phase).toMatchObject({ phase: "failed", text: "second" });
    await backend.invoke("dictation_dismiss", { session: first + 1 });
    expect(backend.peek().dictation.phase).toEqual({ phase: "idle" });
    backend.destroy();
  });

  it("docs/dictation.md §28: the phone shows no cards, whatever the setting", async () => {
    const backend = new MockBackend({ role: "phone", now: () => clock, history: [] });
    await backend.invoke("dictation_start");
    backend.simulateDictationFailed("粘贴超时", "kept text");
    tick(MOCK_DICTATION_FAILED_DWELL_MS);
    expect(backend.peek().dictation.phase).toEqual({ phase: "idle" });
    backend.destroy();
  });

  it("docs/dictation.md §28: a paste take carries its insert check; 未写入 is a card, a copy is never checked", async () => {
    const backend = new MockBackend({ now: () => clock, history: [], insertCheck: "not_written" });
    const take = async () => {
      await backend.invoke("dictation_start");
      tick(MOCK_MIC_READY_MS + 3200);
      await backend.invoke("dictation_stop");
      tick(MOCK_ASR_MS + MOCK_REFINE_MS);
      return backend.peek().dictation.phase;
    };
    expect(await take()).toMatchObject({ phase: "done", via: "paste", check: "not_written" });
    expect(backend.peek().history_recent[0]?.outcome).toEqual({
      kind: "inserted",
      via: "paste",
      check: "not_written",
    });
    tick(MOCK_DICTATION_FAILED_DWELL_MS * 10);
    expect(backend.peek().dictation.phase.phase).toBe("done");
    await backend.invoke("dictation_dismiss", { session: backend.peek().dictation.session });
    backend.setInsertCheck("written");
    expect(await take()).toMatchObject({ phase: "done", check: "written" });
    tick(MOCK_DICTATION_DWELL_MS);
    expect(backend.peek().dictation.phase).toEqual({ phase: "idle" });
    // 检查文字是否写入 off: no check at all.
    await backend.invoke("settings_set_engines", {
      engines: { ...defaultEngineSettings(), insert_check: false },
    });
    expect(await take()).not.toHaveProperty("check");
    tick(MOCK_DICTATION_DWELL_MS);
    // A copy (the window changed) is never checked.
    await backend.invoke("settings_set_engines", { engines: defaultEngineSettings() });
    backend.simulateWindowSwitch(true);
    expect(await take()).not.toHaveProperty("check");
    backend.destroy();
  });

  it("caps the in-memory history at the core's limit", async () => {
    const full: HistoryEntry[] = Array.from({ length: HISTORY_LIMIT }, (_, i) => ({
      id: `id-${i}`,
      at_ms: T0 - i,
      raw_text: "r",
      text: "t",
      refined: false,
      asr_model: "m",
      duration_ms: 1,
      asr_ms: 1,
      outcome: { kind: "inserted", via: "paste" },
      starred: false,
      mode: "whole_take",
      kind: "dictation",
    }));
    const backend = new MockBackend({ now: () => clock, history: full });
    await backend.invoke("settings_set_engines", {
      engines: { ...defaultEngineSettings(), refine_enabled: false },
    });
    await backend.invoke("dictation_start");
    await backend.invoke("dictation_stop");
    tick(MOCK_ASR_MS);
    expect(backend.peek().history_total).toBe(HISTORY_LIMIT);
    expect(backend.peek().history_recent).toHaveLength(HISTORY_RECENT);
    expect(backend.peek().history_recent[0]?.text).toBe(MOCK_DICTATION_RAW);
    // The oldest entry went: the last one kept is the one before it.
    const oldest = await backend.historyQuery({ offset: HISTORY_LIMIT - 1, limit: 1 });
    expect(oldest.entries[0]?.id).toBe(`id-${HISTORY_LIMIT - 2}`);
    backend.destroy();
  });

  /** A desktop with the streaming model on disk: 本地模型预览 is ready by default
   *  (docs/dictation.md §11.10). */
  function liveBackend(
    local_preview = true,
    engines: Partial<EngineSettings> = {},
    providerKeys: { provider: ProviderId; kind: ServiceKind }[] = [],
  ) {
    return new MockBackend({
      now: () => clock,
      history: [],
      providerKeys,
      settings: { engines: { ...defaultEngineSettings(), local_preview, ...engines } },
      models: {
        [MOCK_STREAMING_MODEL_ID]: {
          kind: "installed",
          path: `~/.local/share/voltip/models/${MOCK_STREAMING_MODEL_ID}`,
          installed_at: 1_758_600_000,
        },
      },
    });
  }

  it("regression: with live preview ready the mock emits ready → throttled partials → a committed sentence → processing with the preview (docs/dictation.md §11)", async () => {
    const backend = liveBackend();
    expect(backend.peek().engines).toMatchObject({
      live_ready: true,
      live_source: "local",
      preview_source: "local",
    });
    expect(backend.peek().engines.asr_provider).toBe("builtin");
    const events = collect(backend);
    await backend.invoke("dictation_start");
    expect(backend.peek().dictation.phase).toEqual({
      phase: "listening",
      started_at: T0,
      ready: false,
      locked: false,
    });
    tick(MOCK_MIC_READY_MS);
    expect(backend.peek().dictation.phase).toEqual({
      phase: "listening",
      started_at: T0 + MOCK_MIC_READY_MS,
      ready: true,
      locked: false,
    });
    // Each step is one full `dictation` push with the script's LiveText, tagged with whose words
    // they are (§11.10).
    for (const [n, live] of MOCK_LIVE_SCRIPT.entries()) {
      tick(MOCK_LIVE_STEP_MS);
      expect(backend.peek().dictation.phase, `step ${n}`).toEqual({
        phase: "listening",
        started_at: T0 + MOCK_MIC_READY_MS,
        ready: true,
        live: { ...live, source: "local" },
        locked: false,
      });
    }
    const last = MOCK_LIVE_SCRIPT.at(-1);
    if (!last) throw new Error("script");
    expect(last.committed).toHaveLength(1);
    expect(last.current.length).toBeGreaterThan(0);
    // The script is exhausted: more time changes nothing.
    tick(MOCK_LIVE_STEP_MS * 3);
    const phase = backend.peek().dictation.phase;
    expect(phase.phase === "listening" && phase.live).toEqual({ ...last, source: "local" });
    // Stop: the preview (committed + current, CJK joined without spaces) rides into processing
    // until the whole take is recognised, whose text then takes its place.
    await backend.invoke("dictation_stop");
    const preview = livePreviewText(last);
    expect(preview).toBe("把这段逻辑抽成一个 helper，然后在 session assembly 里复用");
    expect(backend.peek().dictation.phase).toEqual({
      phase: "processing",
      stage: "transcribing",
      started_at: T0 + MOCK_MIC_READY_MS + MOCK_LIVE_STEP_MS * (MOCK_LIVE_SCRIPT.length + 3),
      stage_started_at: T0 + MOCK_MIC_READY_MS + MOCK_LIVE_STEP_MS * (MOCK_LIVE_SCRIPT.length + 3),
      preview,
    });
    tick(MOCK_ASR_MS);
    expect(backend.peek().dictation.phase).toMatchObject({
      stage: "refining",
      preview: MOCK_DICTATION_RAW,
    });
    tick(MOCK_REFINE_MS);
    expect(backend.peek().dictation.phase).toMatchObject({
      phase: "done",
      text: MOCK_DICTATION_TEXT,
    });
    // One listening push per step plus ready and start, all on the same session.
    const dictation = events.filter((e) => e.type === "dictation");
    expect(dictation.filter((e) => e.phase.phase === "listening")).toHaveLength(
      MOCK_LIVE_SCRIPT.length + 2,
    );
    expect(new Set(dictation.map((e) => e.session))).toEqual(new Set([1]));
    backend.destroy();
  });

  it("regression: the recognised text replaces the preview, and the text that goes out replaces that, only where the pill shows words", async () => {
    const processing = (backend: MockBackend) => {
      const phase = backend.peek().dictation.phase;
      if (phase.phase !== "processing") throw new Error(phase.phase);
      return { stage: phase.stage, preview: phase.preview };
    };
    const last = MOCK_LIVE_SCRIPT.at(-1);
    if (!last) throw new Error("script");
    // The words of the preview, those of the transcript with the dictionary's spellings, and, where
    // the sentences went in as they were spoken, the text that was written.
    const backend = liveBackend();
    await backend.invoke("dictionary_add", {
      entry: { term: "SessionAssembly", heard_as: ["session assembly"], enabled: true },
    });
    await backend.invoke("dictation_start");
    tick(MOCK_MIC_READY_MS + MOCK_LIVE_STEP_MS * MOCK_LIVE_SCRIPT.length);
    await backend.invoke("dictation_stop");
    expect(processing(backend)).toEqual({ stage: "transcribing", preview: livePreviewText(last) });
    tick(MOCK_ASR_MS);
    expect(processing(backend)).toEqual({
      stage: "refining",
      preview: MOCK_DICTATION_RAW.replace("session assembly", "SessionAssembly"),
    });
    backend.destroy();

    const typing = liveBackend(true, { output_mode: "live_inject" });
    await typing.invoke("dictation_start");
    tick(MOCK_MIC_READY_MS + MOCK_LIVE_STEP_MS * MOCK_LIVE_SCRIPT.length);
    await typing.invoke("dictation_stop");
    tick(MOCK_FINALIZE_MS);
    const inserting = processing(typing);
    tick(MOCK_FINALIZE_MS);
    const done = typing.peek().dictation.phase;
    expect(done.phase === "done" && inserting).toEqual({
      stage: "inserting",
      preview: done.phase === "done" && done.text,
    });
    typing.destroy();

    // A pill that shows no words shows none now.
    const silent = liveBackend(false);
    await silent.invoke("dictation_start");
    tick(MOCK_MIC_READY_MS + MOCK_LIVE_STEP_MS * MOCK_LIVE_SCRIPT.length);
    await silent.invoke("dictation_stop");
    tick(MOCK_ASR_MS);
    expect(processing(silent)).toEqual({ stage: "refining", preview: undefined });
    silent.destroy();
  });

  it("regression: without the streaming model or with 本地模型预览 off there are no partials and no preview", async () => {
    for (const backend of [
      new MockBackend({ now: () => clock, history: [] }),
      liveBackend(false),
    ]) {
      expect(backend.peek().engines.live_ready).toBe(false);
      await backend.invoke("dictation_start");
      tick(MOCK_MIC_READY_MS);
      tick(MOCK_LIVE_STEP_MS * (MOCK_LIVE_SCRIPT.length + 1));
      const listening = backend.peek().dictation.phase;
      expect(listening).toEqual({
        phase: "listening",
        started_at: T0 + MOCK_MIC_READY_MS,
        ready: true,
        locked: false,
      });
      expect(listening.phase === "listening" && "live" in listening).toBe(false);
      await backend.invoke("dictation_stop");
      const processing = backend.peek().dictation.phase;
      expect(processing.phase === "processing" && "preview" in processing).toBe(false);
      backend.destroy();
      clock = T0;
    }
  });

  it("docs/dictation.md section 11.10: a realtime model's take streams whatever the pill shows — its own words tagged with the service, the local model's, or none", async () => {
    const realtime: Partial<EngineSettings> = {
      asr_provider: "aliyun",
      providers: { aliyun: { asr_model: "qwen-audio-3.1-asr-flash-streaming" } },
      refine_enabled: false,
    };
    const keys = [{ provider: "aliyun" as const, kind: "asr" as const }];
    const last = MOCK_LIVE_SCRIPT.at(-1);
    if (!last) throw new Error("script");
    const cases = [
      { provider_preview: true, local_preview: true, source: "stream", provider: "aliyun" },
      { provider_preview: false, local_preview: true, source: "local", provider: undefined },
      { provider_preview: false, local_preview: false, source: undefined, provider: undefined },
    ] as const;
    const seen = [];
    for (const { provider_preview, local_preview } of cases) {
      const backend = liveBackend(local_preview, { ...realtime, provider_preview }, keys);
      const engines = backend.peek().engines;
      await backend.invoke("dictation_start");
      tick(MOCK_MIC_READY_MS);
      tick(MOCK_LIVE_STEP_MS * (MOCK_LIVE_SCRIPT.length + 1));
      const listening = backend.peek().dictation.phase;
      await backend.invoke("dictation_stop");
      const processing = backend.peek().dictation.phase;
      tick(MOCK_FINALIZE_MS);
      const done = backend.peek().dictation.phase;
      seen.push({
        switches: { provider_preview, local_preview },
        engines: {
          live_ready: engines.live_ready,
          live_source: engines.live_source,
          preview_source: engines.preview_source,
          preview_provider: engines.preview_provider,
          effective_output_mode: engines.effective_output_mode,
        },
        live: listening.phase === "listening" ? listening.live : listening.phase,
        preview: processing.phase === "processing" ? processing.preview !== undefined : undefined,
        // The stream's sentences are the take's text, seen or not.
        done:
          done.phase === "done"
            ? { text: done.text, mode: done.mode, live_error: done.live_error }
            : done.phase,
      });
      backend.destroy();
      clock = T0;
    }
    expect(seen).toEqual(
      cases.map(({ provider_preview, local_preview, source, provider }) => ({
        switches: { provider_preview, local_preview },
        engines: {
          live_ready: true,
          live_source: "stream",
          preview_source: source,
          preview_provider: provider,
          effective_output_mode: "streaming_final",
        },
        // The take runs as 边说边识别: the pill's words say it streams where they are the stream's
        // (`LiveText.streaming`, added 2026-11-23 for the pill's notices). Next to the hidden
        // stream the local model's words are a preview only, so they do not: changed on purpose in
        // the review of 2026-11-24, as the core's `on_live`; the rule of this test is unchanged.
        live:
          source === undefined
            ? undefined
            : {
                ...last,
                source,
                streaming: source === "stream",
                ...(provider === undefined ? {} : { provider }),
              },
        preview: source !== undefined,
        done: { text: livePreviewText(last), mode: "streaming_final", live_error: undefined },
      })),
    );
  });

  it("regression: simulateLiveDegraded keeps the text shown so far, ignores later partials and leaves the final text alone; stop / cancel before ready drop the late ready mark", async () => {
    const backend = liveBackend();
    await backend.invoke("dictation_start");
    tick(MOCK_MIC_READY_MS);
    tick(MOCK_LIVE_STEP_MS * 2);
    const shown = MOCK_LIVE_SCRIPT[1];
    backend.simulateLiveDegraded("live tap overrun: the decoder fell behind the microphone");
    expect(backend.peek().dictation.phase).toEqual({
      phase: "listening",
      started_at: T0 + MOCK_MIC_READY_MS,
      ready: true,
      live: {
        ...shown,
        source: "local",
        degraded: "live tap overrun: the decoder fell behind the microphone",
      },
      locked: false,
    });
    tick(MOCK_LIVE_STEP_MS * MOCK_LIVE_SCRIPT.length);
    const phase = backend.peek().dictation.phase;
    expect(phase.phase === "listening" && phase.live?.current).toBe(shown?.current);
    await backend.invoke("dictation_stop");
    // The degraded preview still rides into processing; the final text is unaffected.
    expect(backend.peek().dictation.phase).toMatchObject({
      stage: "transcribing",
      preview: shown?.current,
    });
    tick(MOCK_ASR_MS + MOCK_REFINE_MS);
    expect(backend.peek().dictation.phase).toMatchObject({
      phase: "done",
      text: MOCK_DICTATION_TEXT,
    });
    tick(MOCK_DICTATION_DWELL_MS);
    // Degrading while not listening is a no-op; a degraded mark before any partial creates an
    // empty LiveText so the home card can show the note.
    backend.simulateLiveDegraded("ignored");
    expect(backend.peek().dictation.phase).toEqual({ phase: "idle" });
    await backend.invoke("dictation_start");
    tick(MOCK_MIC_READY_MS);
    backend.simulateLiveDegraded("open failed");
    expect(backend.peek().dictation.phase).toMatchObject({
      live: { committed: [], current: "", degraded: "open failed" },
    });
    await backend.invoke("dictation_cancel");
    tick(MOCK_DICTATION_DWELL_MS);
    // Stop before the device is ready: the ready timer must not resurrect `listening`.
    await backend.invoke("dictation_start");
    await backend.invoke("dictation_stop");
    tick(MOCK_MIC_READY_MS + MOCK_LIVE_STEP_MS);
    expect(backend.peek().dictation.phase.phase).toBe("processing");
    tick(MOCK_ASR_MS + MOCK_REFINE_MS + MOCK_DICTATION_DWELL_MS);
    await backend.invoke("dictation_start");
    await backend.invoke("dictation_cancel");
    tick(MOCK_MIC_READY_MS + MOCK_LIVE_STEP_MS);
    expect(backend.peek().dictation.phase).toEqual({ phase: "cancelled", injected_chars: 0 });
    backend.destroy();
  });
});

describe("MockBackend history, engines and secrets", () => {
  const NOW = 1_758_700_000_000;

  it("seeds the sample rows as real HistoryEntry records dated by local calendar day, newest first", () => {
    const backend = new MockBackend({ now: () => NOW });
    const history = backend.peek().history_recent;
    expect(history).toEqual(sampleHistory(NOW));
    // The protected-field placeholder (no text) is not a history entry.
    expect(history).toHaveLength(historyEntries.filter((r) => r.text.length > 0).length);
    for (let i = 1; i < history.length; i += 1)
      expect(history[i - 1]?.at_ms ?? 0).toBeGreaterThanOrEqual(history[i]?.at_ms ?? 0);
    const today = startOfLocalDay(NOW);
    const todays = history.filter((e) => e.at_ms >= today);
    expect(todays).toHaveLength(2);
    for (const e of todays) expect(e.at_ms).toBeLessThanOrEqual(NOW);
    expect(history.filter((e) => e.at_ms < today && e.at_ms >= today - 86_400_000)).toHaveLength(3);
    const kinds = history.map((e) => e.outcome.kind);
    expect(kinds.filter((k) => k === "inserted")).toHaveLength(4);
    expect(kinds.filter((k) => k === "clipboard")).toHaveLength(1);
    expect(kinds.filter((k) => k === "failed")).toHaveLength(1);
    expect(history.find((e) => e.refined)?.refine_model).toBe(MOCK_ENGINE_BUILTIN.refine_model);
    expect(history.find((e) => !e.refined)?.refine_model).toBeUndefined();
    // Just after midnight the "today" rows still land on today, in order, never in the future.
    const midnight = startOfLocalDay(NOW) + 60_000;
    const early = sampleHistory(midnight);
    for (const row of early.filter((e) => e.at_ms >= startOfLocalDay(midnight)))
      expect(row.at_ms).toBeLessThanOrEqual(midnight);
    // (Both today rows may sit on the day floor, so only non-increasing is required here.)
    for (let i = 1; i < early.length; i += 1)
      expect(early[i - 1]?.at_ms ?? 0).toBeGreaterThanOrEqual(early[i]?.at_ms ?? 0);
    // Mid-morning: the 14:32 row is pulled back but stays ahead of the 11:08 row.
    const morning = startOfLocalDay(NOW) + 11 * 3_600_000 + 10 * 60_000;
    const [first, second] = sampleHistory(morning);
    expect(first?.at_ms).toBeGreaterThan(second?.at_ms ?? 0);
    expect(first?.at_ms).toBeLessThanOrEqual(morning);
  });

  it("appIcons answers for the applications of the history that have one, at most a hundred (docs/dictation.md §18.12)", async () => {
    const backend = new MockBackend({ now: () => NOW });
    // The preview's takes name their applications, and one of them has no icon.
    const ids = (await backend.recentApps()).map((app) => app.id);
    const icons = await backend.appIcons([...ids, "bank"]);
    expect(appIconsSchema.parse(icons)).toEqual(icons);
    expect(ids.filter((id) => icons[id] === undefined)).toEqual(["wechat"]);
    expect(icons).toEqual(
      Object.fromEntries(Object.entries(MOCK_APP_ICONS).filter(([id]) => ids.includes(id))),
    );
    // Not in the history: not said, whatever is installed.
    const url = MOCK_APP_ICONS["code"] ?? "";
    backend.setAppIcons({ bank: url, code: url });
    expect(await backend.appIcons(["bank", "code"])).toEqual({ code: url });
    const past = [...Array.from({ length: 100 }, (_, i) => `x${i}`), "code"];
    expect(await backend.appIcons(past)).toEqual({});
    await backend.invoke("history_clear");
    expect(await backend.appIcons(["code"])).toEqual({});
    backend.destroy();
    const own = new MockBackend({ now: () => NOW, appIcons: {} });
    expect(await own.appIcons(["code"])).toEqual({});
    own.destroy();
  });

  it("history_star, history_delete and history_clear are real on the in-memory list", async () => {
    const backend = new MockBackend({ now: () => NOW });
    const events = collect(backend);
    const first = backend.peek().history_recent[0];
    if (!first) throw new Error("fixture");
    await backend.invoke("history_star", { id: first.id, starred: !first.starred });
    expect(backend.peek().history_recent[0]?.starred).toBe(!first.starred);
    await backend.invoke("history_delete", { id: first.id });
    expect(backend.peek().history_recent.find((e) => e.id === first.id)).toBeUndefined();
    const remaining = backend.peek().history_recent.length;
    await backend.invoke("history_delete", { id: "nope" });
    expect(backend.peek().history_recent).toHaveLength(remaining);
    await backend.invoke("history_clear");
    expect(backend.peek().history_recent).toEqual([]);
    expect(events.every((e) => e.type === "history")).toBe(true);
    expect(events).toHaveLength(4);
  });

  it("resolves the built-in engines without their host, folds settings_set_engines into settings and re-emits engines", async () => {
    const backend = new MockBackend({ now: () => NOW });
    const engines = backend.peek().engines;
    expect(engines).toMatchObject({
      asr_provider: "builtin",
      asr_ready: true,
      asr_model: MOCK_ENGINE_BUILTIN.asr_model,
      asr_host: "",
      local_ready: false,
      live_ready: false,
      effective_output_mode: "whole_take",
      refine_enabled: true,
      llm_provider: "builtin",
      refine_ready: true,
      refine_model: MOCK_ENGINE_BUILTIN.refine_model,
      refine_host: "",
      inject: "paste",
    });
    expect(engines.providers.map((p) => p.id)).toEqual([
      "builtin",
      "local",
      "openai",
      "groq",
      "google",
      "xai",
      "mistral",
      "siliconflow",
      "aliyun",
      "volcengine_speech",
      "tencent",
      "iflytek",
      "iflytek_rtasr",
      "baidu",
      "stepfun",
      "deepseek",
      "kimi",
      "glm",
      "volcengine",
      "hunyuan",
      "mimo",
      "openrouter",
      "ollama",
      "custom",
    ]);
    expect(backend.peek().settings.engines).toEqual(defaultEngineSettings());
    const events = collect(backend);
    await backend.invoke("settings_set_engines", {
      engines: {
        ...defaultEngineSettings(),
        asr_provider: "custom",
        llm_provider: "custom",
        providers: {
          custom: {
            asr_url: "https://asr.corp.example/v1",
            asr_model: "whisper-large-v3",
            llm_url: "https://llm.corp.example",
            llm_model: "gpt-x",
          },
        },
        chinese_script: "traditional",
        language: "zh",
        refine_enabled: false,
        inject: "clipboard_only",
      },
    });
    expect(events.map((e) => e.type)).toEqual(["settings", "engines", "models"]);
    expect(backend.peek().settings.engines.providers?.custom?.asr_model).toBe("whisper-large-v3");
    expect(backend.peek().settings.engines.chinese_script).toBe("traditional");
    expect(backend.peek().engines).toMatchObject({
      asr_provider: "custom",
      asr_ready: true,
      asr_host: "asr.corp.example",
      asr_model: "whisper-large-v3",
      language: "zh",
      refine_enabled: false,
      refine_host: "llm.corp.example",
      refine_model: "gpt-x",
      inject: "clipboard_only",
    });
    // Back to the defaults: the built-in service again, and still no host.
    await backend.invoke("settings_set_engines", { engines: defaultEngineSettings() });
    expect(backend.peek().engines.asr_host).toBe("");
    expect(backend.peek().engines.language).toBeUndefined();
  });

  it("a build without the built-in service falls back to the on-device model and no clean-up", () => {
    const backend = new MockBackend({ now: () => NOW, builtIn: {} });
    expect(backend.peek().engines).toMatchObject({
      asr_provider: "local",
      asr_ready: false,
      asr_issue: "model_not_installed",
      local_model: "qwen3-asr-0.6b",
      refine_ready: false,
      refine_issue: "no_provider",
    });
    expect(backend.peek().engines.llm_provider).toBeUndefined();
    expect(backend.peek().engines.providers.some((p) => p.id === "builtin")).toBe(false);
    expect(backend.peek().models[0]?.active).toBe(true);
  });

  it("regression: provider_key_set flips only the set/source flags and never stores or echoes the value", async () => {
    const backend = new MockBackend({ now: () => NOW });
    const groq = () => providerStatus(backend.peek().engines, "groq");
    expect(groq()?.llm?.key).toEqual({ set: false, source: "none" });
    expect(groq()?.llm?.issue).toBe("key_missing");
    await backend.invoke("provider_key_set", {
      provider: "groq",
      kind: "llm",
      value: "gsk_secret_value",
    });
    expect(groq()?.llm?.key).toEqual({ set: true, source: "user" });
    expect(groq()?.asr?.key).toEqual({ set: true, source: "user" });
    expect(groq()?.llm?.issue).toBeUndefined();
    expect(JSON.stringify(backend.peek())).not.toContain("gsk_secret_value");
    expect(JSON.stringify(backend.log)).not.toContain("gsk_secret_value");
    await backend.invoke("provider_key_set", { provider: "groq", kind: "asr", value: null });
    expect(groq()?.llm?.key).toEqual({ set: false, source: "none" });
    // The custom endpoint keeps one key per service.
    await backend.invoke("provider_key_set", { provider: "custom", kind: "asr", value: "tok" });
    const custom = providerStatus(backend.peek().engines, "custom");
    expect(custom?.asr?.key.set).toBe(true);
    expect(custom?.llm?.key.set).toBe(false);
    expect(backend.log.every((e) => e.type === "engines")).toBe(true);
    // A key-less provider refuses one.
    await backend.invoke("provider_key_set", { provider: "local", kind: "asr", value: "x" });
    expect(backend.log.at(-1)).toMatchObject({ type: "error" });
    // A secret store that refuses the write: the core says so and keeps what it had.
    backend.simulateKeyStoreFailure("钥匙串不可用");
    await backend.invoke("provider_key_set", { provider: "groq", kind: "asr", value: "gsk_x" });
    expect(backend.log.at(-1)).toEqual({ type: "error", message: "钥匙串不可用" });
    expect(groq()?.asr?.key).toEqual({ set: false, source: "none" });
    backend.simulateKeyStoreFailure(null);
    await backend.invoke("provider_key_set", { provider: "groq", kind: "asr", value: "gsk_x" });
    expect(groq()?.asr?.key).toEqual({ set: true, source: "user" });
  });

  it("provider_probe refuses what the core refuses up front and lists models otherwise", async () => {
    vi.useFakeTimers();
    try {
      const backend = new MockBackend({
        now: () => NOW,
        probeModels: { custom: ["b", "a"] },
      });
      const events = collect(backend);
      await backend.invoke("provider_probe", { provider: "openai", kind: "asr" });
      expect(events.at(-1)).toMatchObject({
        type: "provider_probe",
        result: "failed",
        reason: "key_missing",
      });
      await backend.invoke("provider_probe", { provider: "custom", kind: "llm" });
      expect(events.at(-1)).toMatchObject({ result: "failed", reason: "invalid_url" });
      await backend.invoke("provider_probe", { provider: "local", kind: "asr" });
      expect(events.at(-1)).toMatchObject({ result: "failed", reason: "unsupported" });
      await backend.invoke("provider_probe", {
        provider: "custom",
        kind: "asr",
        baseUrl: "http://10.0.0.2:8000/v1",
      });
      vi.advanceTimersByTime(MOCK_PROBE_MS);
      expect(events.at(-1)).toMatchObject({ result: "ok", models: ["a", "b"] });
      await backend.invoke("provider_probe", { provider: "groq", kind: "llm", key: "gsk_draft" });
      vi.advanceTimersByTime(MOCK_PROBE_MS);
      expect(events.at(-1)).toMatchObject({ provider: "groq", result: "ok" });
      expect(JSON.stringify(backend.log)).not.toContain("gsk_draft");
      await backend.providerConsoleOpen("groq");
      expect(backend.consolesOpened).toEqual(["groq"]);
      await expect(backend.providerConsoleOpen("custom")).rejects.toThrow("custom: no key page");
      // docs/dictation.md §3.5: Model Studio's page of free quota and usage, nobody else's.
      await backend.providerConsoleOpen("aliyun", "quota");
      expect(backend.quotaPagesOpened).toEqual(["aliyun"]);
      await expect(backend.providerConsoleOpen("groq", "quota")).rejects.toThrow(
        "groq: no quota page",
      );
      // §3.16: a setup page for the vendors that have a step besides the key.
      await backend.providerConsoleOpen("tencent", "setup");
      expect(backend.setupPagesOpened).toEqual(["tencent"]);
      await expect(backend.providerConsoleOpen("groq", "setup")).rejects.toThrow(
        "groq: no setup page",
      );
      await backend.guideOpen("providers", "en", "tencent");
      expect(backend.guidesOpened.at(-1)).toEqual({
        page: "providers",
        locale: "en",
        provider: "tencent",
      });
      expect(
        backend
          .peek()
          .engines.providers.filter((p) => p.quota === true)
          .map((p) => p.id),
      ).toEqual(["aliyun"]);
      backend.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("provider_models_refresh lists the saved endpoint's models for the selects, as the core does (docs/dictation.md §3.3)", async () => {
    vi.useFakeTimers();
    try {
      const backend = new MockBackend({ now: () => NOW, probeModels: { groq: ["b", "a"] } });
      const listed = () => providerStatus(backend.peek().engines, "groq")?.llm?.listed;
      // Nothing to ask without a key, or of the built-in and on-device providers.
      await backend.invoke("provider_models_refresh", { provider: "groq", kind: "llm" });
      await backend.invoke("provider_models_refresh", { provider: "builtin", kind: "llm" });
      await backend.invoke("provider_models_refresh", { provider: "local", kind: "asr" });
      expect(backend.modelRefreshes).toBe(0);
      await backend.invoke("provider_key_set", { provider: "groq", kind: "llm", value: "gsk_a" });
      await backend.invoke("provider_models_refresh", { provider: "groq", kind: "llm" });
      expect(listed()).toBeUndefined();
      vi.advanceTimersByTime(MOCK_PROBE_MS);
      expect(listed()).toEqual(["a", "b"]);
      expect(providerStatus(backend.peek().engines, "groq")?.asr?.listed).toBeUndefined();
      // Another endpoint hides it; a new key drops it.
      const engines = backend.peek().settings.engines;
      await backend.invoke("settings_set_engines", {
        engines: { ...engines, providers: { groq: { llm_url: "https://relay.example.test/v1" } } },
      });
      expect(listed()).toBeUndefined();
      await backend.invoke("settings_set_engines", { engines });
      expect(listed()).toEqual(["a", "b"]);
      await backend.invoke("provider_key_set", { provider: "groq", kind: "llm", value: "gsk_b" });
      expect(listed()).toBeUndefined();
      // A 测试连接 with the saved values fills it too; one with a typed key does not.
      await backend.invoke("provider_probe", { provider: "groq", kind: "llm", key: "gsk_draft" });
      vi.advanceTimersByTime(MOCK_PROBE_MS);
      expect(listed()).toBeUndefined();
      await backend.invoke("provider_probe", { provider: "groq", kind: "llm" });
      vi.advanceTimersByTime(MOCK_PROBE_MS);
      expect(listed()).toEqual(["a", "b"]);
      backend.destroy();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("MockBackend local models (docs/dictation.md §10)", () => {
  const NOW = 1_758_700_000_000;
  let clock = NOW;
  const tick = (ms: number) => {
    clock += ms;
    vi.advanceTimersByTime(ms);
  };
  beforeEach(() => {
    clock = NOW;
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("seeds the six catalogue tiers as not installed and inactive; the phone has none", () => {
    const backend = new MockBackend({ now: () => clock });
    expect(backend.peek().models.map((m) => m.id)).toEqual([
      "qwen3-asr-0.6b",
      "qwen3-asr-1.7b",
      "sense-voice-small",
      "paraformer-zh",
      "zipformer-stream-zh-en",
      "medasr",
    ]);
    expect(backend.peek().models.map((m) => m.state)).toEqual(
      MOCK_MODEL_CATALOGUE.map(() => ({ kind: "not_installed" })),
    );
    expect(backend.peek().models.every((m) => !m.active)).toBe(true);
    // Names and descriptions in the core's words; tiers, capabilities and sizes per docs §10 / §11.
    expect(backend.peek().models.map((m) => [m.name, m.engine, m.tier, m.capabilities])).toEqual([
      ["均衡", "transcribe_cpp", "balanced", ["offline"]],
      ["高精度", "transcribe_cpp", "accurate", ["offline"]],
      ["轻量", "sense_voice", "light", ["offline"]],
      ["轻量 · 中文", "paraformer", "light", ["offline"]],
      ["实时预览", "zipformer_streaming", "streaming", ["streaming"]],
      ["医学口述", "transcribe_cpp", "medical", ["offline", "whole_take_only"]],
    ]);
    expect(backend.peek().models.map((m) => m.recommended)).toEqual([
      true,
      false,
      false,
      false,
      false,
      false,
    ]);
    expect(MOCK_MODEL_CATALOGUE.map((m) => m.size_bytes)).toEqual([
      690_417_824, 1_692_554_208, 239_549_735, 227_405_559, 169_347_218, 127_712_448,
    ]);
    // docs/dictation.md §10.10: only MedASR comes under terms, not agreed to yet.
    expect(backend.peek().models.map((m) => m.terms)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { kind: "hai_def", accepted: false },
    ]);
    expect(MOCK_STREAMING_MODEL_ID).toBe("zipformer-stream-zh-en");
    const phone = new MockBackend({ role: "phone", now: () => clock });
    expect(phone.peek().models).toEqual([]);
    backend.destroy();
    phone.destroy();
  });

  it("downloads a model under terms once they were agreed to, and opens only their pages (docs/dictation.md §10.10)", async () => {
    const backend = new MockBackend({ now: () => clock });
    const errors: string[] = [];
    backend.on((event) => {
      if (event.type === "error") errors.push(event.message);
    });
    await backend.invoke("model_download", { id: MOCK_MEDICAL_MODEL_ID });
    await backend.invoke("model_import", { id: MOCK_MEDICAL_MODEL_ID });
    expect(errors).toEqual([MOCK_TERMS_FIRST, MOCK_TERMS_FIRST]);
    const medasr = () => backend.peek().models.find((m) => m.id === MOCK_MEDICAL_MODEL_ID);
    expect(medasr()?.state.kind).toBe("not_installed");
    await backend.invoke("model_terms_accept", { id: MOCK_MEDICAL_MODEL_ID });
    expect(medasr()?.terms).toEqual({ kind: "hai_def", accepted: true });
    await backend.invoke("model_download", { id: MOCK_MEDICAL_MODEL_ID });
    expect(medasr()?.state.kind).toBe("downloading");
    // Nothing to agree to: an unknown id, a model under no terms.
    await backend.invoke("model_terms_accept", { id: "nope" });
    await backend.invoke("model_terms_accept", { id: "sense-voice-small" });
    expect(errors.slice(2)).toEqual([
      "models: 目录中没有 nope",
      "models: sense-voice-small 没有使用条款",
    ]);
    await backend.modelTermsOpen(MOCK_MEDICAL_MODEL_ID, "terms");
    await backend.modelTermsOpen(MOCK_MEDICAL_MODEL_ID, "policy");
    expect(backend.modelTermsOpened).toEqual([MOCK_TERMS_PAGES.terms, MOCK_TERMS_PAGES.policy]);
    await expect(backend.modelTermsOpen("sense-voice-small", "terms")).rejects.toThrow(
      "model_terms_open: sense-voice-small comes under no terms",
    );
    backend.destroy();
  });

  it("regression: model_download streams progress → verifying → installed and flips local_ready for the selected model", async () => {
    const backend = new MockBackend({ now: () => clock });
    await backend.invoke("settings_set_engines", {
      engines: {
        ...defaultEngineSettings(),
        asr_provider: "local",
        local_model: "sense-voice-small",
      },
    });
    // Local mode before the download: resolved to the model, host "local", not ready.
    expect(backend.peek().engines).toMatchObject({
      asr_provider: "local",
      local_model: "sense-voice-small",
      local_ready: false,
      asr_host: "",
      asr_model: "轻量",
    });
    expect(engineReady(backend.peek().engines)).toBe(false);
    expect(backend.peek().models.map((m) => m.active)).toEqual([
      false,
      false,
      true,
      false,
      false,
      false,
    ]);
    const events = collect(backend);
    await backend.invoke("model_download", { id: "sense-voice-small" });
    const total = 239_549_735;
    const state = () => backend.peek().models[2]?.state;
    expect(state()).toEqual({ kind: "downloading", received: 0, total, file: MOCK_MODEL_FILE });
    for (let n = 1; n <= MOCK_MODEL_TICKS; n += 1) {
      tick(MOCK_MODEL_TICK_MS);
      expect(state()).toEqual({
        kind: "downloading",
        received: Math.round((total * n) / MOCK_MODEL_TICKS),
        total,
        file: MOCK_MODEL_FILE,
      });
    }
    tick(MOCK_MODEL_TICK_MS);
    expect(state()).toEqual({ kind: "verifying" });
    expect(backend.peek().engines.local_ready).toBe(false);
    tick(MOCK_MODEL_TICK_MS);
    expect(state()).toEqual({
      kind: "installed",
      path: `${MOCK_MODELS_ROOT}/sense-voice-small`,
      installed_at: Math.floor(clock / 1000),
    });
    expect(backend.peek().engines.local_ready).toBe(true);
    expect(engineReady(backend.peek().engines)).toBe(true);
    // Every progress step is a full `models` push; `engines` is re-emitted once, on readiness.
    expect(events.filter((e) => e.type === "models")).toHaveLength(MOCK_MODEL_TICKS + 3);
    expect(events.filter((e) => e.type === "engines")).toHaveLength(1);
    // A second download of an installed model is a no-op.
    await backend.invoke("model_download", { id: "sense-voice-small" });
    expect(state()?.kind).toBe("installed");
    backend.destroy();
  });

  it("regression: installing the on-device model clears 模型未下载 on its card while the built-in service is in use", async () => {
    // Screenshot check 2026-09-29: after 均衡 finished downloading, the 本机 card still said
    // 模型未下载 until something else re-reported the engines.
    const backend = new MockBackend({ now: () => clock });
    const localIssue = () =>
      backend.peek().engines.providers.find((p) => p.id === "local")?.asr?.issue;
    expect(backend.peek().engines.asr_provider).toBe("builtin");
    expect(localIssue()).toBe("model_not_installed");
    const events = collect(backend);
    const id = backend.peek().models[0]?.id ?? "";
    await backend.invoke("model_download", { id });
    for (let n = 0; n <= MOCK_MODEL_TICKS + 1; n += 1) tick(MOCK_MODEL_TICK_MS);
    expect(backend.peek().models[0]?.state.kind).toBe("installed");
    expect(localIssue()).toBeUndefined();
    expect(backend.peek().engines.asr_provider).toBe("builtin");
    expect(events.filter((e) => e.type === "engines")).toHaveLength(1);
    backend.destroy();
  });

  it("regression: cancel returns to not_installed, simulateModelFailed keeps the failure until a retry succeeds", async () => {
    const backend = new MockBackend({ now: () => clock });
    const state = () => backend.peek().models[3]?.state;
    await backend.invoke("model_download", { id: "paraformer-zh" });
    tick(MOCK_MODEL_TICK_MS);
    expect(state()?.kind).toBe("downloading");
    await backend.invoke("model_cancel", { id: "paraformer-zh" });
    expect(state()).toEqual({ kind: "not_installed" });
    tick(MOCK_MODEL_TICK_MS * (MOCK_MODEL_TICKS + 3));
    expect(state()).toEqual({ kind: "not_installed" });
    // Cancelling something that is not downloading is a no-op.
    await backend.invoke("model_cancel", { id: "paraformer-zh" });
    expect(state()).toEqual({ kind: "not_installed" });
    // A failure mid-way: the timer stops, the message is kept, retry = download again.
    await backend.invoke("model_download", { id: "paraformer-zh" });
    tick(MOCK_MODEL_TICK_MS);
    backend.simulateModelFailed("paraformer-zh", "sha256 mismatch · model.int8.onnx");
    expect(state()).toEqual({ kind: "failed", message: "sha256 mismatch · model.int8.onnx" });
    tick(MOCK_MODEL_TICK_MS * (MOCK_MODEL_TICKS + 3));
    expect(state()?.kind).toBe("failed");
    backend.simulateModelFailed("nope", "ignored");
    await backend.invoke("model_download", { id: "paraformer-zh" });
    tick(MOCK_MODEL_TICK_MS * (MOCK_MODEL_TICKS + 2));
    expect(state()?.kind).toBe("installed");
    // Removing deletes the directory; removing an absent model is a no-op.
    await backend.invoke("model_remove", { id: "paraformer-zh" });
    expect(state()).toEqual({ kind: "not_installed" });
    await backend.invoke("model_remove", { id: "paraformer-zh" });
    expect(state()).toEqual({ kind: "not_installed" });
    backend.destroy();
  });

  it("model_import verifies, then installs or names what is missing; the folder and the links open what the catalogue names (docs/dictation.md section 10)", async () => {
    const backend = new MockBackend({ now: () => clock });
    const state = () => backend.peek().models[2]?.state;
    const sense = backend.peek().models[2];
    expect(sense?.id).toBe("sense-voice-small");
    expect(sense?.dir).toBe(`${MOCK_MODELS_ROOT}/sense-voice-small`);
    expect(sense?.files.map((f) => f.name)).toEqual(["model.int8.onnx", "tokens.txt"]);
    expect(sense?.files[0]?.urls[0]).toMatch(
      /^https:\/\/huggingface\.co\/.+\/resolve\/main\/model\.int8\.onnx$/,
    );
    backend.simulateImportProblems("sense-voice-small", {
      missing: ["tokens.txt"],
      mismatched: [],
    });
    await backend.invoke("model_import", { id: "sense-voice-small" });
    expect(state()).toEqual({ kind: "verifying" });
    tick(MOCK_MODEL_TICK_MS);
    expect(state()).toEqual({ kind: "import_incomplete", missing: ["tokens.txt"], mismatched: [] });
    // A download still works from there; an import while verifying is a no-op.
    backend.simulateImportProblems("sense-voice-small", undefined);
    await backend.invoke("model_import", { id: "sense-voice-small" });
    await backend.invoke("model_import", { id: "sense-voice-small" });
    tick(MOCK_MODEL_TICK_MS);
    expect(state()?.kind).toBe("installed");
    await backend.invoke("model_import", { id: "sense-voice-small" });
    expect(state()?.kind).toBe("installed");
    await backend.invoke("model_import", { id: "nope" });
    expect(backend.peek().models.every((m) => m.id !== "nope")).toBe(true);
    // The opens record what they would hand to the shell, and refuse anything off the catalogue.
    await backend.modelFolderOpen("sense-voice-small");
    expect(backend.modelFoldersOpened).toEqual(["sense-voice-small"]);
    await backend.modelLinkOpen("sense-voice-small", "tokens.txt", 1);
    expect(backend.modelLinksOpened).toEqual([sense?.files[1]?.urls[1]]);
    await expect(backend.modelFolderOpen("nope")).rejects.toThrow("no model nope");
    await expect(backend.modelLinkOpen("sense-voice-small", "evil.txt", 0)).rejects.toThrow(
      "model_link_open: sense-voice-small evil.txt 0",
    );
    await expect(backend.modelLinkOpen("sense-voice-small", "tokens.txt", 2)).rejects.toThrow(
      "model_link_open: sense-voice-small tokens.txt 2",
    );
    backend.destroy();
    // A phone has no library: the import is refused like the download.
    const phone = new MockBackend({ role: "phone", now: () => clock });
    const errors: string[] = [];
    phone.on((e) => {
      if (e.type === "error") errors.push(e.message);
    });
    await phone.invoke("model_import", { id: "sense-voice-small" });
    expect(errors.some((m) => m.includes("手机端不支持本地模型"))).toBe(true);
    phone.destroy();
  });

  it("regression: activation writes settings_set_engines; removing the active model drops local_ready; unknown ids are refused", async () => {
    const backend = new MockBackend({
      now: () => clock,
      models: {
        "sense-voice-small": {
          kind: "installed",
          path: `${MOCK_MODELS_ROOT}/sense-voice-small`,
          installed_at: 1_758_600_000,
        },
      },
    });
    expect(backend.peek().models[2]?.state.kind).toBe("installed");
    expect(backend.peek().engines.asr_provider).toBe("builtin");
    // `local_model: null` in local mode resolves to the catalogue default (qwen3-asr-0.6b, not
    // installed here): not ready.
    await backend.invoke("settings_set_engines", {
      engines: { ...defaultEngineSettings(), asr_provider: "local" },
    });
    expect(backend.peek().engines).toMatchObject({
      asr_provider: "local",
      local_model: "qwen3-asr-0.6b",
      local_ready: false,
      asr_host: "",
      asr_model: "均衡",
    });
    expect(backend.peek().models.map((m) => m.active)).toEqual([
      true,
      false,
      false,
      false,
      false,
      false,
    ]);
    // Picking the installed light model: active moves, readiness follows.
    await backend.invoke("settings_set_engines", {
      engines: {
        ...defaultEngineSettings(),
        asr_provider: "local",
        local_model: "sense-voice-small",
      },
    });
    expect(backend.peek().engines).toMatchObject({
      local_model: "sense-voice-small",
      local_ready: true,
      asr_model: "轻量",
    });
    expect(backend.peek().models.map((m) => m.active)).toEqual([
      false,
      false,
      true,
      false,
      false,
      false,
    ]);
    // Picking the other (not installed) light model: readiness drops.
    await backend.invoke("settings_set_engines", {
      engines: { ...defaultEngineSettings(), asr_provider: "local", local_model: "paraformer-zh" },
    });
    expect(backend.peek().engines).toMatchObject({
      local_model: "paraformer-zh",
      local_ready: false,
      asr_model: "轻量 · 中文",
    });
    expect(backend.peek().models.map((m) => m.active)).toEqual([
      false,
      false,
      false,
      true,
      false,
      false,
    ]);
    // Back to the built-in service: nothing is active, no host, local fields cleared.
    await backend.invoke("settings_set_engines", {
      engines: { ...defaultEngineSettings(), local_model: "sense-voice-small" },
    });
    expect(backend.peek().engines).toMatchObject({
      asr_provider: "builtin",
      local_ready: false,
      asr_host: "",
    });
    expect(backend.peek().engines.local_model).toBeUndefined();
    expect(backend.peek().models.every((m) => !m.active)).toBe(true);
    // Removing the model the local mode points at makes it not ready again.
    await backend.invoke("settings_set_engines", {
      engines: {
        ...defaultEngineSettings(),
        asr_provider: "local",
        local_model: "sense-voice-small",
      },
    });
    expect(backend.peek().engines.local_ready).toBe(true);
    const events = collect(backend);
    await backend.invoke("model_remove", { id: "sense-voice-small" });
    expect(backend.peek().engines.local_ready).toBe(false);
    expect(events.map((e) => e.type)).toEqual(["models", "engines"]);
    // Unknown ids: SetEngines refuses (nothing changes), download reports an error.
    await backend.invoke("settings_set_engines", {
      engines: { ...defaultEngineSettings(), asr_provider: "local", local_model: "whisper" },
    });
    expect(backend.peek().settings.engines.local_model).toBe("sense-voice-small");
    await backend.invoke("model_download", { id: "whisper" });
    expect(events.filter((e) => e.type === "error").map((e) => e.message)).toEqual([
      "engines: 未知的本地模型 whisper",
      "models: 未知的本地模型 whisper",
    ]);
    const phone = new MockBackend({ role: "phone", now: () => clock });
    const phoneEvents = collect(phone);
    await phone.invoke("model_download", { id: "sense-voice-small" });
    expect(phoneEvents).toEqual([{ type: "error", message: "models: 手机端不支持本地模型" }]);
    // destroy() stops an in-flight download.
    await backend.invoke("model_download", { id: "paraformer-zh" });
    backend.destroy();
    phone.destroy();
    tick(MOCK_MODEL_TICK_MS * (MOCK_MODEL_TICKS + 3));
    expect(backend.peek().models[3]?.state.kind).toBe("downloading");
  });

  it("regression: live_ready is 本地模型预览 plus the streaming model's install state, whatever the provider is; each switch folds into settings on its own", async () => {
    const backend = new MockBackend({ now: () => clock });
    expect(backend.peek().settings.engines).toMatchObject({
      provider_preview: true,
      local_preview: true,
    });
    expect(backend.peek().engines.live_ready).toBe(false);
    const events = collect(backend);
    // Installing the streaming model flips readiness (one `engines` push, local_ready untouched).
    await backend.invoke("model_download", { id: MOCK_STREAMING_MODEL_ID });
    tick(MOCK_MODEL_TICK_MS * (MOCK_MODEL_TICKS + 3));
    expect(backend.peek().models[4]?.state.kind).toBe("installed");
    expect(backend.peek().engines).toMatchObject({
      asr_provider: "builtin",
      local_ready: false,
      live_ready: true,
      preview_source: "local",
    });
    expect(events.filter((e) => e.type === "engines")).toHaveLength(1);
    // The streaming model is never the recognition model: local mode still resolves the default.
    await backend.invoke("settings_set_engines", {
      engines: { ...defaultEngineSettings(), asr_provider: "local" },
    });
    expect(backend.peek().engines).toMatchObject({
      local_model: "qwen3-asr-0.6b",
      live_ready: true,
    });
    expect(backend.peek().models[4]?.active).toBe(false);
    // docs/dictation.md §11.10: the provider's words off leave the local model's preview alone.
    await backend.invoke("settings_set_engines", {
      engines: { ...defaultEngineSettings(), provider_preview: false },
    });
    expect(backend.peek().settings.engines.provider_preview).toBe(false);
    expect(backend.peek().engines).toMatchObject({ live_ready: true, preview_source: "local" });
    // Switching 本地模型预览 off: the setting is persisted and readiness drops at once.
    await backend.invoke("settings_set_engines", {
      engines: { ...defaultEngineSettings(), local_preview: false },
    });
    expect(backend.peek().settings.engines.local_preview).toBe(false);
    expect(backend.peek().engines.live_ready).toBe(false);
    expect(backend.peek().engines.preview_source).toBeUndefined();
    await backend.invoke("settings_set_engines", { engines: defaultEngineSettings() });
    expect(backend.peek().engines.live_ready).toBe(true);
    // Removing the streaming model drops readiness again.
    await backend.invoke("model_remove", { id: MOCK_STREAMING_MODEL_ID });
    expect(backend.peek().engines.live_ready).toBe(false);
    backend.destroy();
  });
});

describe("MockBackend locale, auto-update and updater (docs/frontend.md §7)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("settings_set_locale and settings_set_auto_update fold into settings", async () => {
    const backend = new MockBackend();
    expect(backend.peek().settings.locale).toBe("system");
    expect(backend.peek().settings.auto_update).toBe(false);
    await backend.invoke("settings_set_locale", { locale: "en" });
    await backend.invoke("settings_set_auto_update", { enabled: true });
    expect(backend.peek().settings.locale).toBe("en");
    expect(backend.peek().settings.auto_update).toBe(true);
    expect(backend.log.filter((e) => e.type === "settings")).toHaveLength(2);
    // A seeded locale survives construction.
    expect(new MockBackend({ settings: { locale: "zh-cn" } }).peek().settings.locale).toBe("zh-cn");
  });

  it("settings_set_recording folds into settings and refuses what the core refuses (docs/dictation.md section 22)", async () => {
    const backend = new MockBackend();
    expect(backend.peek().settings.recording).toEqual({
      source: "microphone",
      output_device: null,
      max_minutes: DEFAULT_MAX_MINUTES,
      echo_cancel: true,
      ready_sound: "off",
    });
    // Echo cancellation off (docs/dictation.md §22.6) and the ready sound modes (§30.3): kept as
    // saved, like the rest.
    const mixed = {
      source: "mixed" as const,
      output_device: "fake:speakers",
      max_minutes: 60,
      echo_cancel: false,
      ready_sound: "silent" as const,
    };
    await backend.invoke("settings_set_recording", { recording: mixed });
    expect(backend.peek().settings.recording).toEqual(mixed);
    await backend.invoke("settings_set_recording", { recording: { ...mixed, ready_sound: "on" } });
    expect(backend.peek().settings.recording.ready_sound).toBe("on");
    await backend.invoke("settings_set_recording", { recording: mixed });
    for (const bad of [
      { ...mixed, max_minutes: 15 },
      { ...mixed, output_device: " " },
      { ...mixed, output_device: "x".repeat(1025) },
    ]) {
      await backend.invoke("settings_set_recording", { recording: bad });
      const last = backend.log.at(-1);
      expect(last?.type === "error" && last.message.startsWith("recording.")).toBe(true);
    }
    expect(backend.peek().settings.recording).toEqual(mixed);
  });

  it("update_check answers checking → available and update_install streams download → ready → installing", async () => {
    const backend = new MockBackend();
    expect(backend.peek().update).toEqual({ state: "idle" });
    expect(await backend.updateStatus()).toEqual({ state: "idle" });
    await backend.invoke("update_check");
    expect(backend.peek().update.state).toBe("checking");
    // A second check while checking is a no-op.
    await backend.invoke("update_check");
    expect(backend.log.filter((e) => e.type === "update")).toHaveLength(1);
    vi.advanceTimersByTime(MOCK_UPDATE_CHECK_MS);
    expect(backend.peek().update).toMatchObject({
      state: "available",
      version: MOCK_AVAILABLE_VERSION,
      current: MOCK_CURRENT_VERSION,
    });
    await backend.invoke("update_install");
    const ticks: UpdateStatus[] = [];
    for (let i = 0; i < MOCK_UPDATE_TICKS; i += 1) {
      ticks.push(backend.peek().update);
      vi.advanceTimersByTime(MOCK_UPDATE_TICK_MS);
    }
    expect(ticks.map((u) => u.state)).toEqual(["downloading", "downloading", "downloading"]);
    const received = ticks.map((u) => (u.state === "downloading" ? u.received : -1));
    expect(received).toEqual([16_000_000, 32_000_000, MOCK_UPDATE_TOTAL_BYTES]);
    expect(ticks.map((u) => (u.state === "downloading" ? u.total : -1))).toEqual([
      MOCK_UPDATE_TOTAL_BYTES,
      MOCK_UPDATE_TOTAL_BYTES,
      MOCK_UPDATE_TOTAL_BYTES,
    ]);
    expect(backend.peek().update).toEqual({ state: "ready", version: MOCK_AVAILABLE_VERSION });
    // install while downloading / installing is ignored; a second install from ready re-emits installing.
    vi.advanceTimersByTime(MOCK_UPDATE_TICK_MS);
    expect(backend.peek().update).toEqual({ state: "installing", version: MOCK_AVAILABLE_VERSION });
    await backend.invoke("update_install");
    await backend.invoke("update_check");
    expect(backend.peek().update.state).toBe("installing");
    expect(await backend.updateStatus()).toEqual({
      state: "installing",
      version: MOCK_AVAILABLE_VERSION,
    });
  });

  it("the phone's updates (docs/dictation.md section 20.9): a check asks as the desktop's does, the install opens a page instead of downloading, and an install from a store asks nothing", async () => {
    const phone = new MockBackend({ role: "phone" });
    await expect(phone.invoke("update_install")).rejects.toThrow(PHONE_NOTHING_TO_INSTALL);
    await phone.invoke("update_check");
    vi.advanceTimersByTime(MOCK_UPDATE_CHECK_MS);
    expect(phone.peek().update).toMatchObject({
      state: "available",
      version: MOCK_AVAILABLE_VERSION,
    });
    await phone.invoke("update_install");
    expect(phone.updatePagesOpened).toEqual([MOCK_AVAILABLE_VERSION]);
    // Nothing is downloaded on the phone: the status stays where the check left it.
    vi.advanceTimersByTime(MOCK_UPDATE_TICK_MS * (MOCK_UPDATE_TICKS + 2));
    expect(phone.peek().update.state).toBe("available");
    phone.destroy();
    const store = new MockBackend({ role: "phone", update: { state: "store", version: "0.0.1" } });
    await store.invoke("update_check");
    vi.advanceTimersByTime(MOCK_UPDATE_CHECK_MS);
    expect(store.peek().update).toEqual({ state: "store", version: "0.0.1" });
    expect(store.log.filter((e) => e.type === "update")).toHaveLength(0);
    await store.invoke("update_install");
    expect(store.updatePagesOpened).toEqual(["store"]);
    store.destroy();
  });

  it("the built-in service previews itself when it says so (docs/dictation.md section 11.8): live_source cloud without the model, and the streaming modes take effect; with the switch off it shows nothing and still writes the streaming modes' text; other providers follow the old rule", async () => {
    const builtIn = {
      asr: { model: MOCK_ENGINE_BUILTIN.asr_model, key: true, preview: true },
      llm: { model: MOCK_ENGINE_BUILTIN.refine_model, key: true },
    };
    const backend = new MockBackend({ builtIn });
    expect(backend.peek().engines).toMatchObject({
      live_ready: true,
      live_source: "cloud",
      preview_source: "cloud",
      preview_provider: "builtin",
    });
    const engines = backend.peek().settings.engines;
    await backend.invoke("settings_set_engines", {
      engines: { ...engines, output_mode: "live_inject" },
    });
    expect(backend.peek().engines.effective_output_mode).toBe("live_inject");
    // docs/dictation.md §11.10: the provider's words off, the built-in service previews nothing
    // while a whole take is spoken. The rule for live_ready changed on purpose (user report
    // 2026-11-23: 边说边识别 with the switch off wrote the on-device model's text): the built-in
    // service writes the streaming modes' text whatever the switch says, so they still take effect.
    await backend.invoke("settings_set_engines", {
      engines: { ...engines, provider_preview: false },
    });
    expect(backend.peek().engines.live_ready).toBe(true);
    expect(backend.peek().engines.live_source).toBeUndefined();
    expect(backend.peek().engines.preview_source).toBeUndefined();
    expect(backend.peek().engines.effective_output_mode).toBe("whole_take");
    // In a streaming mode the built-in service recognises the take as it is spoken, unseen.
    await backend.invoke("settings_set_engines", {
      engines: { ...engines, provider_preview: false, output_mode: "streaming_final" },
    });
    expect(backend.peek().engines).toMatchObject({
      live_ready: true,
      live_source: "cloud",
      effective_output_mode: "streaming_final",
    });
    expect(backend.peek().engines.preview_source).toBeUndefined();
    expect(backend.peek().engines.preview_provider).toBeUndefined();
    // Another provider does not preview by decoding again: without the model, no source.
    await backend.invoke("settings_set_engines", {
      engines: {
        ...engines,
        asr_provider: "custom",
        providers: { custom: { asr_url: "https://asr.example.test" } },
      },
    });
    expect(backend.peek().engines.live_source).toBeUndefined();
    backend.destroy();
    // A built-in service that does not say so (the default here) has no source without the model.
    const quiet = new MockBackend();
    expect(quiet.peek().engines).toMatchObject({ live_ready: false });
    expect(quiet.peek().engines.live_source).toBeUndefined();
    quiet.destroy();
  });

  it("update_install from ready installs at once; from idle it is ignored", async () => {
    const backend = new MockBackend({ update: { state: "ready", version: "9.9.9" } });
    await backend.invoke("update_install");
    expect(backend.peek().update).toEqual({ state: "installing", version: "9.9.9" });
    const idle = new MockBackend();
    await idle.invoke("update_install");
    expect(idle.peek().update).toEqual({ state: "idle" });
  });

  it("simulateUpdate reaches disabled / failed, and a disabled build never checks", async () => {
    const backend = new MockBackend({ update: { state: "disabled" } });
    await backend.invoke("update_check");
    expect(backend.peek().update).toEqual({ state: "disabled" });
    backend.simulateUpdate({ state: "failed", message: "offline" });
    expect(backend.peek().update).toEqual({ state: "failed", message: "offline" });
    await backend.invoke("update_check");
    expect(backend.peek().update.state).toBe("checking");
    backend.destroy();
    vi.advanceTimersByTime(MOCK_UPDATE_CHECK_MS);
    // destroy() cleared the pending check.
    expect(backend.peek().update.state).toBe("checking");
  });
});

describe("MockBackend activation (docs/dictation.md §13)", () => {
  const T0 = 1_758_700_000_000;
  let clock = T0;
  beforeEach(() => {
    clock = T0;
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const tick = (ms: number) => {
    clock += ms;
    vi.advanceTimersByTime(ms);
  };
  const edge = (backend: MockBackend, pressed: boolean, source?: "hotkey" | "cli" | "ui") =>
    backend.invoke("hotkey_edge", source === undefined ? { pressed } : { pressed, source });

  it("regression: settings_set_activation persists all three values and re-emits settings; a value above MAX_ACTIVATION_MS is refused with an error event and nothing changes", async () => {
    const backend = new MockBackend({ now: () => clock, history: [] });
    expect(backend.peek().settings).toMatchObject({
      activation: "hold",
      hold_threshold_ms: 300,
      extra_recording_ms: 0,
    });
    const events = collect(backend);
    await backend.invoke("settings_set_activation", {
      activation: "hold_or_toggle",
      holdThresholdMs: 450,
      extraRecordingMs: 200,
    });
    expect(backend.peek().settings).toMatchObject({
      activation: "hold_or_toggle",
      hold_threshold_ms: 450,
      extra_recording_ms: 200,
    });
    expect(events.map((e) => e.type)).toEqual(["settings"]);
    await backend.invoke("settings_set_activation", {
      activation: "toggle",
      holdThresholdMs: MAX_ACTIVATION_MS + 1,
      extraRecordingMs: 0,
    });
    await backend.invoke("settings_set_activation", {
      activation: "toggle",
      holdThresholdMs: 300,
      extraRecordingMs: MAX_ACTIVATION_MS + 1,
    });
    expect(events.slice(1).map((e) => e.type)).toEqual(["error", "error"]);
    expect(events[1]?.type === "error" && events[1].message).toMatch(/5000/);
    expect(backend.peek().settings.activation).toBe("hold_or_toggle");
    expect(backend.peek().settings.hold_threshold_ms).toBe(450);
    // The cap itself is fine.
    await backend.invoke("settings_set_activation", {
      activation: "toggle",
      holdThresholdMs: MAX_ACTIVATION_MS,
      extraRecordingMs: MAX_ACTIVATION_MS,
    });
    expect(backend.peek().settings.activation).toBe("toggle");
    // The other settings are untouched.
    const {
      activation: _a,
      hold_threshold_ms: _h,
      extra_recording_ms: _e,
      ...rest
    } = backend.peek().settings;
    const {
      activation: _da,
      hold_threshold_ms: _dh,
      extra_recording_ms: _de,
      ...defaults
    } = defaultSettings();
    expect(rest).toEqual(defaults);
    backend.destroy();
  });

  it("regression: hold mode starts on press and stops on release; a press while listening is ignored (auto-repeat)", async () => {
    const backend = new MockBackend({ now: () => clock, history: [] });
    await edge(backend, true, "hotkey");
    expect(backend.peek().dictation.phase).toMatchObject({ phase: "listening", locked: false });
    tick(MOCK_MIC_READY_MS);
    await edge(backend, true, "hotkey");
    expect(backend.peek().dictation).toMatchObject({ session: 1, phase: { phase: "listening" } });
    tick(1000);
    await edge(backend, false, "hotkey");
    expect(backend.peek().dictation.phase).toMatchObject({
      phase: "processing",
      stage: "transcribing",
    });
    // A release while processing does nothing; the take finishes as a whole take.
    await edge(backend, false, "hotkey");
    tick(MOCK_ASR_MS + MOCK_REFINE_MS);
    expect(backend.peek().dictation.phase).toMatchObject({ phase: "done", mode: "whole_take" });
    // Done / failed / cancelled count as idle (§13): a press starts the next take at once. While
    // processing the press is dropped (the core's pending press is not simulated).
    await edge(backend, true, "hotkey");
    expect(backend.peek().dictation).toMatchObject({ session: 2, phase: { phase: "listening" } });
    await edge(backend, false, "hotkey");
    await edge(backend, true, "hotkey");
    expect(backend.peek().dictation).toMatchObject({ session: 2, phase: { phase: "processing" } });
    backend.destroy();
  });

  it("regression: toggle mode starts on press, ignores release and stops on the next press", async () => {
    const backend = new MockBackend({
      now: () => clock,
      history: [],
      settings: { activation: "toggle" },
    });
    await edge(backend, true);
    await edge(backend, false);
    tick(MOCK_MIC_READY_MS + 500);
    expect(backend.peek().dictation.phase).toMatchObject({ phase: "listening", locked: false });
    await edge(backend, true);
    expect(backend.peek().dictation.phase.phase).toBe("processing");
    await edge(backend, false);
    expect(backend.peek().dictation.phase.phase).toBe("processing");
    backend.destroy();
  });

  it("regression: hold_or_toggle stops on a release held past the threshold; a short press locks (listening.locked) and the next press stops; releases while locked are ignored", async () => {
    const backend = new MockBackend({
      now: () => clock,
      history: [],
      settings: { activation: "hold_or_toggle", hold_threshold_ms: 300 },
    });
    const events = collect(backend);
    // Long hold: stop.
    await edge(backend, true);
    tick(MOCK_MIC_READY_MS + 400);
    await edge(backend, false);
    expect(backend.peek().dictation.phase.phase).toBe("processing");
    tick(MOCK_ASR_MS + MOCK_REFINE_MS + MOCK_DICTATION_DWELL_MS);
    expect(backend.peek().dictation.phase).toEqual({ phase: "idle" });
    // Short press: lock. The flag rides on every later listening push (ready, partials).
    await edge(backend, true);
    tick(120);
    await edge(backend, false);
    expect(backend.peek().dictation.phase).toMatchObject({
      phase: "listening",
      ready: false,
      locked: true,
    });
    tick(MOCK_MIC_READY_MS);
    expect(backend.peek().dictation.phase).toMatchObject({
      phase: "listening",
      ready: true,
      locked: true,
    });
    await edge(backend, false);
    expect(backend.peek().dictation.phase).toMatchObject({ phase: "listening", locked: true });
    tick(2000);
    await edge(backend, true);
    expect(backend.peek().dictation.phase.phase).toBe("processing");
    // Exactly the threshold counts as a hold.
    tick(MOCK_ASR_MS + MOCK_REFINE_MS + MOCK_DICTATION_DWELL_MS);
    await edge(backend, true);
    tick(300);
    await edge(backend, false);
    expect(backend.peek().dictation.phase.phase).toBe("processing");
    const locked = events.filter(
      (e) => e.type === "dictation" && e.phase.phase === "listening" && e.phase.locked,
    );
    expect(locked.length).toBeGreaterThanOrEqual(2);
    backend.destroy();
  });

  it("regression: CLI edges toggle on press and cancel on release whatever the mode; atMs is honoured", async () => {
    const backend = new MockBackend({ now: () => clock, history: [] });
    await backend.invoke("hotkey_edge", { pressed: true, source: "cli", atMs: T0 });
    expect(backend.peek().dictation.phase.phase).toBe("listening");
    tick(MOCK_MIC_READY_MS);
    await backend.invoke("hotkey_edge", { pressed: true, source: "cli", atMs: clock });
    expect(backend.peek().dictation.phase.phase).toBe("processing");
    await backend.invoke("hotkey_edge", { pressed: false, source: "cli" });
    expect(backend.peek().dictation.phase).toEqual({ phase: "cancelled", injected_chars: 0 });
    // While processing a CLI press is ignored, like a hotkey press.
    tick(MOCK_DICTATION_DWELL_MS);
    await backend.invoke("hotkey_edge", { pressed: true, source: "cli" });
    await backend.invoke("dictation_stop");
    await backend.invoke("hotkey_edge", { pressed: true, source: "cli" });
    expect(backend.peek().dictation.phase.phase).toBe("processing");
    backend.destroy();
  });

  it("docs/dictation.md §30.4: a new install keeps the microphone open 150 ms after the stop", async () => {
    const backend = new RealMockBackend({ now: () => clock, history: [] });
    expect(backend.peek().settings.extra_recording_ms).toBe(DEFAULT_EXTRA_RECORDING_MS);
    expect(DEFAULT_EXTRA_RECORDING_MS).toBe(150);
    await backend.invoke("dictation_start");
    tick(MOCK_MIC_READY_MS + 1000);
    await backend.invoke("dictation_stop");
    tick(DEFAULT_EXTRA_RECORDING_MS - 1);
    expect(backend.peek().dictation.phase.phase).toBe("listening");
    tick(1);
    expect(backend.peek().dictation.phase).toMatchObject({ phase: "processing" });
    tick(MOCK_ASR_MS + MOCK_REFINE_MS);
    expect(backend.peek().history_recent[0]?.timing?.tail_ms).toBe(DEFAULT_EXTRA_RECORDING_MS);
    backend.destroy();
  });

  it("regression: extra_recording_ms keeps the microphone open after the stop; a second stop closes it at once and a cancel in the window drops the take", async () => {
    const backend = new MockBackend({
      now: () => clock,
      history: [],
      settings: { extra_recording_ms: 500 },
    });
    await backend.invoke("dictation_start");
    tick(MOCK_MIC_READY_MS);
    tick(1000);
    await backend.invoke("dictation_stop");
    expect(backend.peek().dictation.phase.phase).toBe("listening");
    tick(499);
    expect(backend.peek().dictation.phase.phase).toBe("listening");
    tick(1);
    expect(backend.peek().dictation.phase).toMatchObject({
      phase: "processing",
      stage: "transcribing",
    });
    tick(MOCK_ASR_MS + MOCK_REFINE_MS);
    // The tail counts: 1000 ms of speech plus the 500 ms window.
    expect(backend.peek().dictation.phase).toMatchObject({ phase: "done", duration_ms: 1500 });
    tick(MOCK_DICTATION_DWELL_MS);
    // Second stop inside the window: close now.
    await backend.invoke("dictation_start");
    tick(MOCK_MIC_READY_MS + 200);
    await backend.invoke("dictation_stop");
    tick(100);
    await backend.invoke("dictation_stop");
    expect(backend.peek().dictation.phase).toMatchObject({
      phase: "processing",
      started_at: clock,
    });
    tick(MOCK_ASR_MS + MOCK_REFINE_MS + MOCK_DICTATION_DWELL_MS);
    // Cancel inside the window: nothing is recognised.
    await backend.invoke("dictation_start");
    tick(MOCK_MIC_READY_MS);
    await backend.invoke("dictation_stop");
    await backend.invoke("dictation_cancel");
    expect(backend.peek().dictation.phase).toEqual({ phase: "cancelled", injected_chars: 0 });
    tick(600);
    expect(backend.peek().dictation.phase.phase).toBe("cancelled");
    expect(backend.peek().history_recent).toHaveLength(2);
    backend.destroy();
  });
});

describe("MockBackend output modes (docs/dictation.md §12)", () => {
  const T0 = 1_758_700_000_000;
  let clock = T0;
  beforeEach(() => {
    clock = T0;
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const tick = (ms: number) => {
    clock += ms;
    vi.advanceTimersByTime(ms);
  };
  const installed = {
    [MOCK_STREAMING_MODEL_ID]: {
      kind: "installed" as const,
      path: `${MOCK_MODELS_ROOT}/${MOCK_STREAMING_MODEL_ID}`,
      installed_at: 1_758_600_000,
    },
  };
  const last = MOCK_LIVE_SCRIPT.at(-1);
  if (!last) throw new Error("script");
  const preview = livePreviewText(last);
  /** A release build's built-in service, which previews itself (docs/dictation.md §11.8). */
  const PREVIEWING = {
    asr: { model: MOCK_ENGINE_BUILTIN.asr_model, key: true, preview: true },
    llm: { model: MOCK_ENGINE_BUILTIN.refine_model, key: true },
  };

  it("regression: effective_output_mode is the requested mode once the streaming model is installed and whole_take until then; it follows the install state and the 本地模型预览 switch", async () => {
    const backend = new MockBackend({
      now: () => clock,
      history: [],
      settings: { engines: { ...defaultEngineSettings(), output_mode: "streaming_final" } },
    });
    expect(backend.peek().engines).toMatchObject({
      live_ready: false,
      effective_output_mode: "whole_take",
    });
    const events = collect(backend);
    await backend.invoke("model_download", { id: MOCK_STREAMING_MODEL_ID });
    tick(MOCK_MODEL_TICK_MS * (MOCK_MODEL_TICKS + 3));
    expect(backend.peek().engines).toMatchObject({
      live_ready: true,
      effective_output_mode: "streaming_final",
    });
    expect(events.some((e) => e.type === "engines")).toBe(true);
    await backend.invoke("settings_set_engines", {
      engines: { ...backend.peek().settings.engines, local_preview: false },
    });
    expect(backend.peek().engines.effective_output_mode).toBe("whole_take");
    await backend.invoke("settings_set_engines", {
      engines: {
        ...backend.peek().settings.engines,
        local_preview: true,
        output_mode: "live_inject",
      },
    });
    expect(backend.peek().engines.effective_output_mode).toBe("live_inject");
    await backend.invoke("model_remove", { id: MOCK_STREAMING_MODEL_ID });
    expect(backend.peek().engines.effective_output_mode).toBe("whole_take");
    // whole_take never depends on the model.
    await backend.invoke("settings_set_engines", {
      engines: { ...backend.peek().settings.engines, output_mode: "whole_take" },
    });
    expect(backend.peek().engines.effective_output_mode).toBe("whole_take");
    // A test may pin the resolved value directly.
    const pinned = new MockBackend({ engines: { effective_output_mode: "live_inject" } });
    expect(pinned.peek().engines.effective_output_mode).toBe("live_inject");
    backend.destroy();
  });

  it("regression: streaming_final goes finalizing then refining then done with the streaming text, the sentences and the short asr_ms; the history row carries the same mode and segments", async () => {
    const backend = new MockBackend({
      now: () => clock,
      history: [],
      models: installed,
      settings: { engines: { ...defaultEngineSettings(), output_mode: "streaming_final" } },
    });
    expect(backend.peek().engines.effective_output_mode).toBe("streaming_final");
    await backend.invoke("dictation_start");
    tick(MOCK_MIC_READY_MS);
    tick(MOCK_LIVE_STEP_MS * MOCK_LIVE_SCRIPT.length);
    const listening = backend.peek().dictation.phase;
    expect(listening.phase === "listening" && listening.live?.injected).toBe(0);
    await backend.invoke("dictation_stop");
    expect(backend.peek().dictation.phase).toEqual({
      phase: "processing",
      stage: "finalizing",
      started_at: clock,
      stage_started_at: clock,
      preview,
    });
    tick(MOCK_FINALIZE_MS);
    expect(backend.peek().dictation.phase).toMatchObject({ stage: "refining", preview });
    tick(MOCK_REFINE_MS);
    const done = backend.peek().dictation.phase;
    const committed = last.committed[0];
    if (!committed) throw new Error("script");
    const duration = MOCK_LIVE_STEP_MS * MOCK_LIVE_SCRIPT.length;
    expect(done).toEqual({
      phase: "done",
      text: MOCK_DICTATION_TEXT,
      raw_text: preview,
      chars: Array.from(MOCK_DICTATION_TEXT).length,
      via: "paste",
      refined: true,
      duration_ms: duration,
      asr_ms: MOCK_FINALIZE_MS,
      refine_ms: MOCK_REFINE_MS,
      mode: "streaming_final",
      segments: [committed, { text: last.current, start_ms: committed.end_ms, end_ms: duration }],
      timing: expect.objectContaining({ asr_ms: MOCK_FINALIZE_MS, refine_ms: MOCK_REFINE_MS }),
      closes: true,
    });
    expect(backend.peek().history_recent[0]).toMatchObject({
      mode: "streaming_final",
      raw_text: preview,
      refined: true,
      segments: [committed, { text: last.current, start_ms: committed.end_ms, end_ms: duration }],
    });
    expect(backend.peek().history_recent[0]?.live_error).toBeUndefined();
    backend.destroy();
  });

  it("regression: live_inject counts pasted sentences in live.injected, goes finalizing then inserting then done unrefined even with refine on, and a cancel reports injected_chars", async () => {
    const backend = new MockBackend({
      now: () => clock,
      history: [],
      models: installed,
      settings: { engines: { ...defaultEngineSettings(), output_mode: "live_inject" } },
    });
    expect(backend.peek().engines.refine_enabled).toBe(true);
    await backend.invoke("dictation_start");
    tick(MOCK_MIC_READY_MS + MOCK_LIVE_STEP_MS * 3);
    let phase = backend.peek().dictation.phase;
    expect(phase.phase === "listening" && phase.live?.injected).toBe(0);
    tick(MOCK_LIVE_STEP_MS);
    phase = backend.peek().dictation.phase;
    expect(phase.phase === "listening" && phase.live?.committed).toHaveLength(1);
    expect(phase.phase === "listening" && phase.live?.injected).toBe(1);
    tick(MOCK_LIVE_STEP_MS * 2);
    await backend.invoke("dictation_stop");
    expect(backend.peek().dictation.phase).toMatchObject({ stage: "finalizing", preview });
    tick(MOCK_FINALIZE_MS);
    expect(backend.peek().dictation.phase).toEqual({
      phase: "processing",
      stage: "inserting",
      started_at: clock - MOCK_FINALIZE_MS,
      stage_started_at: clock,
      preview,
    });
    tick(MOCK_FINALIZE_MS);
    expect(backend.peek().dictation.phase).toMatchObject({
      phase: "done",
      mode: "live_inject",
      refined: false,
      text: preview,
      raw_text: preview,
      asr_ms: MOCK_FINALIZE_MS,
    });
    expect(backend.peek().dictation.phase).not.toHaveProperty("refine_ms");
    expect(backend.peek().history_recent[0]).toMatchObject({ mode: "live_inject", refined: false });
    expect(backend.peek().history_recent[0]?.refine_model).toBeUndefined();
    tick(MOCK_DICTATION_DWELL_MS);
    // Cancel after the first paste: the pasted characters stay and are reported.
    await backend.invoke("dictation_start");
    tick(MOCK_MIC_READY_MS + MOCK_LIVE_STEP_MS * 4);
    await backend.invoke("dictation_cancel");
    const committed = last.committed[0];
    if (!committed) throw new Error("script");
    expect(backend.peek().dictation.phase).toEqual({
      phase: "cancelled",
      injected_chars: Array.from(committed.text).length,
    });
    tick(MOCK_DICTATION_DWELL_MS);
    // Cancel before any endpoint: nothing was pasted.
    await backend.invoke("dictation_start");
    tick(MOCK_MIC_READY_MS + MOCK_LIVE_STEP_MS);
    await backend.invoke("dictation_cancel");
    expect(backend.peek().dictation.phase).toEqual({ phase: "cancelled", injected_chars: 0 });
    backend.destroy();
  });

  it("regression: a streaming mode without the model runs as a whole take (no finalizing, no live_error); with the model but no text it degrades with live_error; a degraded preview degrades with its reason", async () => {
    const missing = new MockBackend({
      now: () => clock,
      history: [],
      settings: { engines: { ...defaultEngineSettings(), output_mode: "streaming_final" } },
    });
    await missing.invoke("dictation_start");
    tick(MOCK_MIC_READY_MS + 500);
    await missing.invoke("dictation_stop");
    expect(missing.peek().dictation.phase).toMatchObject({ stage: "transcribing" });
    tick(MOCK_ASR_MS + MOCK_REFINE_MS);
    expect(missing.peek().dictation.phase).toMatchObject({ phase: "done", mode: "whole_take" });
    expect(missing.peek().dictation.phase).not.toHaveProperty("live_error");
    expect(missing.peek().dictation.phase).not.toHaveProperty("segments");
    missing.destroy();

    const empty = new MockBackend({
      now: () => clock,
      history: [],
      models: installed,
      settings: {
        engines: { ...defaultEngineSettings(), output_mode: "live_inject", refine_enabled: false },
      },
    });
    await empty.invoke("dictation_start");
    // Stopped before any partial: the streaming final is empty → whole take with the reason.
    tick(MOCK_MIC_READY_MS);
    await empty.invoke("dictation_stop");
    expect(empty.peek().dictation.phase).toMatchObject({ stage: "transcribing" });
    tick(MOCK_ASR_MS);
    expect(empty.peek().dictation.phase).toMatchObject({
      phase: "done",
      mode: "whole_take",
      live_error: MOCK_EMPTY_STREAM_ERROR,
      text: MOCK_DICTATION_RAW,
    });
    expect(empty.peek().history_recent[0]).toMatchObject({
      mode: "whole_take",
      live_error: MOCK_EMPTY_STREAM_ERROR,
    });
    empty.destroy();

    const degraded = new MockBackend({
      now: () => clock,
      history: [],
      models: installed,
      settings: { engines: { ...defaultEngineSettings(), output_mode: "streaming_final" } },
    });
    await degraded.invoke("dictation_start");
    tick(MOCK_MIC_READY_MS + MOCK_LIVE_STEP_MS * 2);
    degraded.simulateLiveDegraded("live tap overrun");
    await degraded.invoke("dictation_stop");
    expect(degraded.peek().dictation.phase).toMatchObject({ stage: "transcribing" });
    tick(MOCK_ASR_MS + MOCK_REFINE_MS);
    expect(degraded.peek().dictation.phase).toMatchObject({
      phase: "done",
      mode: "whole_take",
      live_error: "live tap overrun",
      text: MOCK_DICTATION_TEXT,
    });
    degraded.destroy();
  });

  it("regression: with 服务商的实时文字 off the built-in service still writes the text of a 边说边识别 take; the pill shows the local model's words with 本地模型预览 on and none with it off (docs/dictation.md §11.10)", async () => {
    // User report 2026-11-23 (Windows): 边说边识别 on the built-in service with 服务商的实时文字
    // off took its text from the on-device streaming model (实时预览, Zipformer): poor accuracy,
    // the last words of a take lost (the core's
    // `regression_with_its_words_off_the_built_in_service_still_writes_the_streaming_text`).
    for (const local_preview of [true, false]) {
      const backend = new MockBackend({
        now: () => clock,
        history: [],
        builtIn: PREVIEWING,
        models: installed,
        settings: {
          engines: {
            ...defaultEngineSettings(),
            provider_preview: false,
            local_preview,
            output_mode: "streaming_final",
            refine_enabled: false,
          },
        },
      });
      const engines = backend.peek().engines;
      await backend.invoke("dictation_start");
      tick(MOCK_MIC_READY_MS + MOCK_LIVE_STEP_MS * MOCK_LIVE_SCRIPT.length);
      const listening = backend.peek().dictation.phase;
      await backend.invoke("dictation_stop");
      const stopped = backend.peek().dictation.phase;
      tick(MOCK_FINALIZE_MS);
      const done = backend.peek().dictation.phase;
      backend.destroy();
      expect(
        {
          engines: [
            engines.live_ready,
            engines.live_source,
            engines.preview_source,
            engines.preview_provider,
            engines.effective_output_mode,
          ],
          // The pill: the local model's words with its switch on, none with it off.
          shown:
            listening.phase === "listening" ? (listening.live?.source ?? "none") : listening.phase,
          stage: stopped.phase === "processing" ? stopped.stage : stopped.phase,
          done:
            done.phase === "done"
              ? [done.mode, done.raw_text, done.text, done.live_error]
              : done.phase,
        },
        `本地模型预览 ${local_preview ? "on" : "off"}`,
      ).toEqual({
        engines: [true, "cloud", local_preview ? "local" : undefined, undefined, "streaming_final"],
        shown: local_preview ? "local" : "none",
        stage: "finalizing",
        done: ["streaming_final", preview, preview, undefined],
      });
    }
  });

  it("regression: a streaming take's live text says it streams, a whole take's does not (docs/dictation.md §12)", async () => {
    // The review of 边说边输入, 2026-11-23: the pill could not tell a whole take's preview from the
    // live session that writes a streaming take's text, so it said nothing when that session
    // stopped. The core marks it (`LiveText.streaming`).
    const live = async (output_mode: OutputMode) => {
      const backend = new MockBackend({
        now: () => clock,
        history: [],
        models: installed,
        settings: { engines: { ...defaultEngineSettings(), output_mode, refine_enabled: false } },
      });
      await backend.invoke("dictation_start");
      tick(MOCK_MIC_READY_MS + MOCK_LIVE_STEP_MS * 2);
      const phase = backend.peek().dictation.phase;
      backend.destroy();
      return phase.phase === "listening" ? [phase.live?.streaming, phase.live?.switched] : [];
    };
    expect(await live("whole_take")).toEqual([false, false]);
    expect(await live("streaming_final")).toEqual([true, false]);
    expect(await live("live_inject")).toEqual([true, false]);
  });

  it("regression: 边说边输入 types nothing more once another window is in front: the pill says so, and the end copies what was not typed, offered on its own when sentences were (docs/dictation.md §12, §14.3)", async () => {
    // The review of 边说边输入 on realtime models, 2026-11-23: after a window switch the result card
    // offered the whole take, whose start was typed already; the core copies the rest and sends it
    // as `done.rest` (engine.rs
    // `regression_live_inject_stops_pasting_after_a_window_switch_and_copies_the_rest`).
    const backend = new MockBackend({
      now: () => clock,
      history: [],
      models: installed,
      settings: { engines: { ...defaultEngineSettings(), output_mode: "live_inject" } },
    });
    const listening = () => {
      const phase = backend.peek().dictation.phase;
      return phase.phase === "listening" ? phase.live : undefined;
    };
    const finish = async () => {
      await backend.invoke("dictation_stop");
      tick(MOCK_FINALIZE_MS * 2);
      return backend.peek().dictation.phase;
    };
    // The window changes before the first sentence: nothing is typed, the pill says so once a
    // sentence is due, and the whole text is copied (no `rest`: nothing of it is in the window).
    await backend.invoke("dictation_start");
    tick(MOCK_MIC_READY_MS + MOCK_LIVE_STEP_MS * 2);
    backend.simulateWindowSwitch(true);
    expect(listening()?.switched).toBe(false);
    tick(MOCK_LIVE_STEP_MS * 2);
    expect([listening()?.injected, listening()?.switched, listening()?.streaming]).toEqual([
      0,
      true,
      true,
    ]);
    // The rest of the script: the second sentence grows.
    tick(MOCK_LIVE_STEP_MS * 2);
    let done = await finish();
    expect(done).toMatchObject({
      phase: "done",
      mode: "live_inject",
      via: "clipboard",
      clipboard_code: "target_changed",
      text: preview,
    });
    expect(done).not.toHaveProperty("rest");
    expect(backend.peek().history_recent[0]?.outcome).toMatchObject({ code: "target_changed" });
    await backend.invoke("dictation_dismiss", { session: backend.peek().dictation.session });
    // The window changes after the first sentence was typed: it stays typed, and only the rest is
    // copied; the text is still the whole take.
    backend.simulateWindowSwitch(false);
    await backend.invoke("dictation_start");
    tick(MOCK_MIC_READY_MS + MOCK_LIVE_STEP_MS * 4);
    expect(listening()?.injected).toBe(1);
    backend.simulateWindowSwitch(true);
    tick(MOCK_LIVE_STEP_MS * 2);
    // No sentence was due since: the pill learns of the switch only when one is.
    expect([listening()?.injected, listening()?.switched]).toEqual([1, false]);
    done = await finish();
    expect(done).toMatchObject({
      phase: "done",
      via: "clipboard",
      clipboard_code: "target_changed",
      text: preview,
      rest: last.current,
    });
    await backend.invoke("dictation_dismiss", { session: backend.peek().dictation.session });
    // Switched while a later sentence is due: a cancel keeps only what was typed.
    backend.simulateWindowSwitch(false);
    await backend.invoke("dictation_start");
    tick(MOCK_MIC_READY_MS + MOCK_LIVE_STEP_MS);
    backend.simulateWindowSwitch(true);
    tick(MOCK_LIVE_STEP_MS * 3);
    await backend.invoke("dictation_cancel");
    expect(backend.peek().dictation.phase).toEqual({ phase: "cancelled", injected_chars: 0 });
    backend.destroy();
  });

  it("regression: next to text the built-in service writes unseen, the pill shows the local model's words without 已输入 marks, as a preview only, and the service's failure as the notice that the rest comes after the release (docs/dictation.md §11.10, §12)", async () => {
    // Review of the 2026-11-23 change: with 服务商的实时文字 off, the mock marked the local model's
    // sentences 已输入 on the pill of a 边说边输入 take the built-in service wrote; the core does not
    // (`on_live_injected`: "no pasted marks there"). The review of 2026-11-24 changed two rules of
    // this test on purpose, as the core did: the local model's words there are a preview, so they
    // do not say the take streams and a failure of theirs is no notice (`on_live`,
    // `regression_the_local_previews_failure_next_to_a_hidden_text_session_is_no_streaming_notice`);
    // the service's failure stops the take's text, so the pill says the rest comes after the
    // release in place of the local model's words, which stop (`on_hidden_degraded`). Before, the
    // pill named no reason and went on with them.
    const committed = last.committed[0];
    if (!committed) throw new Error("script");
    const take = (output_mode: "streaming_final" | "live_inject", local_preview = true) =>
      new MockBackend({
        now: () => clock,
        history: [],
        builtIn: PREVIEWING,
        models: installed,
        settings: {
          engines: {
            ...defaultEngineSettings(),
            provider_preview: false,
            local_preview,
            output_mode,
            refine_enabled: false,
          },
        },
      });
    const pill = (backend: MockBackend) => {
      const phase = backend.peek().dictation.phase;
      return phase.phase === "listening" ? phase.live : undefined;
    };
    // 边说边输入: the service pastes the first sentence; the pill shows the local model's words
    // unmarked, as a preview, and a cancel still reports what was pasted.
    const inject = take("live_inject");
    await inject.invoke("dictation_start");
    tick(MOCK_MIC_READY_MS + MOCK_LIVE_STEP_MS * 4);
    expect(pill(inject)).toEqual({ ...MOCK_LIVE_SCRIPT[3], source: "local", injected: 0 });
    await inject.invoke("dictation_cancel");
    expect(inject.peek().dictation.phase).toEqual({
      phase: "cancelled",
      injected_chars: Array.from(committed.text).length,
    });
    inject.destroy();
    // 边说边识别: the service fails; the pill keeps the local model's words with the notice, they
    // stop there, and the take's text falls back to the whole recording with the reason.
    const stream = take("streaming_final");
    await stream.invoke("dictation_start");
    tick(MOCK_MIC_READY_MS + MOCK_LIVE_STEP_MS * 2);
    expect(pill(stream)).toEqual({ ...MOCK_LIVE_SCRIPT[1], source: "local" });
    stream.simulateLiveDegraded("live tap overrun");
    const notice = {
      ...MOCK_LIVE_SCRIPT[1],
      source: "local",
      degraded: "live tap overrun",
      streaming: true,
    };
    expect(pill(stream)).toEqual(notice);
    tick(MOCK_LIVE_STEP_MS * (MOCK_LIVE_SCRIPT.length - 2));
    expect(pill(stream)).toEqual(notice);
    await stream.invoke("dictation_stop");
    tick(MOCK_ASR_MS);
    expect(stream.peek().dictation.phase).toMatchObject({
      phase: "done",
      mode: "whole_take",
      live_error: "live tap overrun",
      text: MOCK_DICTATION_RAW,
    });
    stream.destroy();
    // With 本地模型预览 off the pill has no words: the notice comes on its own.
    const unseen = take("streaming_final", false);
    await unseen.invoke("dictation_start");
    tick(MOCK_MIC_READY_MS + MOCK_LIVE_STEP_MS * 2);
    expect(pill(unseen)).toBeUndefined();
    unseen.simulateLiveDegraded("live tap overrun");
    expect(pill(unseen)).toEqual({
      committed: [],
      current: "",
      injected: 0,
      degraded: "live tap overrun",
      streaming: true,
      switched: false,
    });
    unseen.destroy();
  });

  it("regression: with no words on the pill, 边说边输入's window switch still brings a live text that says so, and a plain paste brings none (docs/dictation.md §12, §14.3)", async () => {
    // The review of 2026-11-24: next to text the built-in service writes unseen, with 本地模型预览
    // off, the mock sent the pill nothing, so it never said that the window had changed; the core
    // sends a live text that only says so (`on_live_injected`), and none for a plain paste (engine.rs
    // `regression_with_its_words_off_the_built_in_service_still_writes_the_streaming_text`: "a plain
    // paste with nothing on the pill made an empty live text").
    const committed = last.committed[0];
    if (!committed) throw new Error("script");
    const backend = new MockBackend({
      now: () => clock,
      history: [],
      builtIn: PREVIEWING,
      models: installed,
      settings: {
        engines: {
          ...defaultEngineSettings(),
          provider_preview: false,
          local_preview: false,
          output_mode: "live_inject",
          refine_enabled: false,
        },
      },
    });
    const pill = () => {
      const phase = backend.peek().dictation.phase;
      return phase.phase === "listening" ? phase.live : undefined;
    };
    // The first sentence is pasted: nothing on the pill, and a cancel reports it.
    await backend.invoke("dictation_start");
    tick(MOCK_MIC_READY_MS + MOCK_LIVE_STEP_MS * 4);
    expect(pill()).toBeUndefined();
    await backend.invoke("dictation_cancel");
    expect(backend.peek().dictation.phase).toEqual({
      phase: "cancelled",
      injected_chars: Array.from(committed.text).length,
    });
    tick(MOCK_DICTATION_DWELL_MS);
    // Another window is in front when the first sentence is due: the live text says so, without
    // words or 已输入 marks, and stays as it is.
    await backend.invoke("dictation_start");
    tick(MOCK_MIC_READY_MS + MOCK_LIVE_STEP_MS * 2);
    backend.simulateWindowSwitch(true);
    tick(MOCK_LIVE_STEP_MS * 2);
    const switched = { committed: [], current: "", injected: 0, streaming: false, switched: true };
    expect(pill()).toEqual(switched);
    tick(MOCK_LIVE_STEP_MS * 2);
    expect(pill()).toEqual(switched);
    await backend.invoke("dictation_stop");
    tick(MOCK_FINALIZE_MS * 2);
    const done = backend.peek().dictation.phase;
    expect(done).toMatchObject({
      phase: "done",
      mode: "live_inject",
      via: "clipboard",
      clipboard_code: "target_changed",
      text: preview,
    });
    expect(done).not.toHaveProperty("rest");
    backend.destroy();
  });

  it("regression: while a fallback model taking whole recordings stands in for the realtime model, the Live preview model's words show while the take is spoken (docs/dictation.md §3.5, §11.10)", async () => {
    // The review of 2026-11-24: the mock's live text loop waited for `live_ready`, which says
    // whether the streaming modes take effect. While the stand-in runs the take whole it is false,
    // and the Live preview model still previews it (`preview_source: local`), but the pill showed
    // nothing. The loop follows the take's own sources now.
    const backend = new MockBackend({
      now: () => clock,
      history: [],
      providerKeys: [{ provider: "aliyun", kind: "asr" }],
      models: installed,
      settings: {
        engines: {
          ...defaultEngineSettings(),
          asr_provider: "aliyun",
          asr_fallback: {
            enabled: true,
            models: [{ provider: "aliyun", model: "qwen-audio-3.1-asr-flash" }],
          },
          output_mode: "streaming_final",
          refine_enabled: false,
        },
      },
    });
    backend.simulateQuotaExhausted("asr", clock + 86_400_000);
    expect(backend.peek().engines).toMatchObject({
      live_ready: false,
      live_source: "local",
      preview_source: "local",
      effective_output_mode: "whole_take",
    });
    await backend.invoke("dictation_start");
    tick(MOCK_MIC_READY_MS + MOCK_LIVE_STEP_MS * MOCK_LIVE_SCRIPT.length);
    const listening = backend.peek().dictation.phase;
    expect(listening.phase === "listening" ? listening.live : listening.phase).toEqual({
      ...last,
      source: "local",
    });
    // The take itself runs whole, through the fallback chain.
    await backend.invoke("dictation_stop");
    tick(MOCK_ASR_MS);
    expect(backend.peek().dictation.phase).toMatchObject({
      phase: "done",
      mode: "whole_take",
      text: MOCK_DICTATION_RAW,
    });
    backend.destroy();
  });

  it("regression: 边说边输入 stops pasting at a paste the system refuses: the rest is copied at the end, offered on its own after typed sentences with the separator in front, and the whole text when the first sentence was refused (docs/dictation.md §12, §14.9)", async () => {
    // The review of 2026-11-24: with the paste refused (GNOME's remote interaction not allowed, or
    // its portal unavailable), the mock went on counting every sentence as typed, on the pill and
    // in a cancel's count, and offered what came after them. The core stops at the paste that fell
    // back to the clipboard and writes everything from there once at the end (engine.rs
    // `live_inject_clipboard_fallback_accumulates_the_rest`); `Done.rest`, the part copied after
    // typed sentences, keeps the separator in front when the window did not change, so the card's
    // 粘贴 continues the typed text (`finish_live_inject`).
    const committed = last.committed[0];
    if (!committed) throw new Error("script");
    const take = (rules: ReplacementRule[] = []) =>
      new MockBackend({
        now: () => clock,
        history: [],
        models: installed,
        rules,
        settings: { engines: { ...defaultEngineSettings(), output_mode: "live_inject" } },
      });
    const pill = (backend: MockBackend) => {
      const phase = backend.peek().dictation.phase;
      return phase.phase === "listening" ? phase.live : undefined;
    };
    const finish = async (backend: MockBackend) => {
      await backend.invoke("dictation_stop");
      tick(MOCK_FINALIZE_MS * 2);
      const done = backend.peek().dictation.phase;
      await backend.invoke("dictation_dismiss", { session: backend.peek().dictation.session });
      return done;
    };
    // Refused from the first sentence: nothing is typed, and the whole text is copied (no `rest`).
    const refused = take();
    refused.simulatePasteRefused(true);
    await refused.invoke("dictation_start");
    tick(MOCK_MIC_READY_MS + MOCK_LIVE_STEP_MS * 4);
    expect([pill(refused)?.committed.length, pill(refused)?.injected]).toEqual([1, 0]);
    await refused.invoke("dictation_cancel");
    expect(refused.peek().dictation.phase).toEqual({ phase: "cancelled", injected_chars: 0 });
    tick(MOCK_DICTATION_DWELL_MS);
    await refused.invoke("dictation_start");
    tick(MOCK_MIC_READY_MS + MOCK_LIVE_STEP_MS * MOCK_LIVE_SCRIPT.length);
    expect([pill(refused)?.injected, pill(refused)?.switched]).toEqual([0, false]);
    let done = await finish(refused);
    expect(done).toMatchObject({
      phase: "done",
      mode: "live_inject",
      via: "clipboard",
      clipboard_code: "remote_denied",
      text: preview,
    });
    expect(done).not.toHaveProperty("rest");
    expect(refused.peek().history_recent[0]?.outcome).toMatchObject({ code: "remote_denied" });
    // Refused after the first sentence was typed: it stays typed, and the rest is offered on its
    // own (the sample joins without a separator: CJK text).
    refused.simulatePasteRefused(false);
    await refused.invoke("dictation_start");
    tick(MOCK_MIC_READY_MS + MOCK_LIVE_STEP_MS * 4);
    expect(pill(refused)?.injected).toBe(1);
    refused.simulatePasteRefused(true);
    tick(MOCK_LIVE_STEP_MS * 2);
    done = await finish(refused);
    expect(done).toMatchObject({
      via: "clipboard",
      clipboard_code: "remote_denied",
      text: preview,
      rest: last.current,
    });
    // Refused at the first sentence and allowed again before the end: the final write pastes the
    // whole text.
    await refused.invoke("dictation_start");
    tick(MOCK_MIC_READY_MS + MOCK_LIVE_STEP_MS * 4);
    refused.simulatePasteRefused(false);
    tick(MOCK_LIVE_STEP_MS * 2);
    expect(pill(refused)?.injected).toBe(0);
    done = await finish(refused);
    expect(done).toMatchObject({ phase: "done", via: "paste", text: preview });
    expect(done).not.toHaveProperty("rest");
    expect(done).not.toHaveProperty("clipboard_code");
    refused.destroy();
    // GNOME's portal unavailable from the first sentence: the same, with its reason.
    const portal = take();
    portal.simulatePortalUnavailable(true);
    await portal.invoke("dictation_start");
    tick(MOCK_MIC_READY_MS + MOCK_LIVE_STEP_MS * MOCK_LIVE_SCRIPT.length);
    expect(pill(portal)?.injected).toBe(0);
    done = await finish(portal);
    expect(done).toMatchObject({ via: "clipboard", clipboard_code: "remote_unavailable" });
    expect(done).not.toHaveProperty("rest");
    portal.destroy();
    // Latin text on both sides of the cut (rules make it so): after a refused paste the copied
    // rest starts with the separator, after a window switch it does not. Only `rest` is compared:
    // the mock runs the rules on the whole text, where the core runs them on each sentence.
    const rule = (id: string, pattern: string, replacement: string): ReplacementRule => ({
      id,
      name: pattern,
      kind: "literal",
      pattern,
      replacement,
      case_sensitive: true,
      enabled: true,
      created_at_ms: 1,
      updated_at_ms: 1,
      source: { kind: "manual" },
      pending: false,
    });
    const latin = take([
      rule("1b4e28ba-2fa1-4d2e-9f6a-0c1d2e3f4a5b", "helper，", "helper."),
      rule("2c5f39cb-3ab2-4e3f-8a7b-1d2e3f4a5b6c", "然后在", "then in"),
    ]);
    const tail = "then in session assembly 里复用";
    for (const [cut, rest] of [
      ["refused", ` ${tail}`],
      ["switched", tail],
    ] as const) {
      latin.simulatePasteRefused(false);
      latin.simulateWindowSwitch(false);
      await latin.invoke("dictation_start");
      tick(MOCK_MIC_READY_MS + MOCK_LIVE_STEP_MS * 4);
      if (cut === "refused") latin.simulatePasteRefused(true);
      else latin.simulateWindowSwitch(true);
      tick(MOCK_LIVE_STEP_MS * 2);
      const finished = await finish(latin);
      expect([cut, finished.phase === "done" ? finished.rest : finished.phase]).toEqual([
        cut,
        rest,
      ]);
    }
    latin.destroy();
  });

  it("regression: the history row of a 边说边识别 take names what wrote its text: 实时预览 on this computer for the local streaming model, the built-in model for the built-in service, also when a scene asks for the mode (docs/dictation.md §3.14, §11.10)", async () => {
    // With the 2026-11-23 report (Windows): a take the on-device 实时预览 model wrote was recorded
    // under the configured model (the core's
    // `regression_a_streamed_take_of_the_local_model_names_it_and_this_computer`).
    const engines = { ...defaultEngineSettings(), refine_enabled: false };
    const streaming = { ...engines, output_mode: "streaming_final" as const };
    const wordsOff = { ...engines, provider_preview: false };
    /** One take, in Slack under a scene asking for 边说边识别 when `scene`: its history row. */
    const row = async (options: MockBackendOptions, scene = false) => {
      const backend = new MockBackend({
        now: () => clock,
        history: [],
        models: installed,
        ...options,
      });
      if (scene) {
        await backend.invoke("scenes_add", {
          scene: {
            name: "流式",
            enabled: true,
            match: { apps: ["slack"], title_contains: [] },
            overrides: { output_mode: "streaming_final" },
          },
        });
        backend.setForegroundApp({ id: "slack", name: "Slack" });
      }
      await backend.invoke("dictation_start");
      tick(MOCK_MIC_READY_MS + MOCK_LIVE_STEP_MS * MOCK_LIVE_SCRIPT.length);
      await backend.invoke("dictation_stop");
      tick(MOCK_ASR_MS + MOCK_FINALIZE_MS);
      const entry = backend.peek().history_recent[0];
      backend.destroy();
      return {
        mode: entry?.mode,
        raw_text: entry?.raw_text,
        asr_model: entry?.asr_model,
        asr_provider: entry?.asr_provider,
      };
    };
    const byLocal = {
      mode: "streaming_final",
      raw_text: preview,
      asr_model: "实时预览",
      asr_provider: "local",
    };
    // The built-in service's takes name its model. The mock records no provider for them, as for
    // its other takes, while the core records `builtin` (§3.14), so the provider is left out here.
    const byBuiltIn = {
      mode: "streaming_final",
      raw_text: preview,
      asr_model: MOCK_ENGINE_BUILTIN.asr_model,
    };
    // A built-in service without a preview of its own: the local streaming model writes the take.
    expect(await row({ settings: { engines: streaming } })).toEqual(byLocal);
    expect(await row({ settings: { engines } }, true)).toEqual(byLocal);
    // The built-in service previewing itself writes it, also with its words off.
    expect(await row({ builtIn: PREVIEWING, settings: { engines: streaming } })).toMatchObject(
      byBuiltIn,
    );
    expect(
      await row({
        builtIn: PREVIEWING,
        settings: { engines: { ...wordsOff, output_mode: "streaming_final" } },
      }),
    ).toMatchObject(byBuiltIn);
    expect(await row({ builtIn: PREVIEWING, settings: { engines: wordsOff } }, true)).toMatchObject(
      byBuiltIn,
    );
    // A whole take names the configured model, as before.
    expect(await row({ settings: { engines } })).toMatchObject({
      mode: "whole_take",
      raw_text: MOCK_DICTATION_RAW,
      asr_model: MOCK_ENGINE_BUILTIN.asr_model,
    });
  });
});

describe("MockBackend personal dictionary and replacement rules (docs/dictation.md section 16)", () => {
  const T0 = 1_758_700_000_000;
  let clock = T0;
  beforeEach(() => {
    clock = T0;
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const tick = (ms: number) => {
    clock += ms;
    vi.advanceTimersByTime(ms);
  };
  const HISTORY_ID = "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
  const draft = (term: string, heard: string[], enabled = true): DictionaryDraft => ({
    term,
    heard_as: heard,
    enabled,
  });
  const rule = (
    name: string,
    pattern: string,
    replacement: string,
    extra: Partial<RuleDraft> = {},
  ): RuleDraft => ({
    name,
    kind: "literal",
    pattern,
    replacement,
    case_sensitive: true,
    enabled: true,
    ...extra,
  });
  const errors = (events: UiEvent[]) =>
    events.flatMap((e) => (e.type === "error" ? [e.message] : []));

  it("regression: dictionary commands behave like the core: drafts wrong on their own reject the call and list clashes are error events with the list kept", async () => {
    const backend = new MockBackend({ now: () => clock, history: [] });
    expect(backend.peek().dictionary).toEqual([]);
    const events = collect(backend);
    await backend.invoke("dictionary_add", { entry: draft(" Voltip ", ["沃提普", ""]) });
    tick(1000);
    await backend.invoke("dictionary_add", {
      entry: draft("good idea", ["谷歌IDR"]),
      historyId: HISTORY_ID,
    });
    const [voltip, good] = backend.peek().dictionary;
    if (!voltip || !good) throw new Error("two entries");
    expect(voltip).toMatchObject({
      term: "Voltip",
      heard_as: ["沃提普"],
      enabled: true,
      source: { kind: "manual" },
      created_at_ms: T0,
      updated_at_ms: T0,
    });
    expect(good.source).toEqual({ kind: "history", history_id: HISTORY_ID });
    // docs/dictation.md §30.6: the first enabled entry gives the recogniser a glossary.
    expect(events.map((e) => e.type)).toEqual(["dictionary", "engines", "dictionary"]);
    // Wrong on its own: the call rejects and nothing is emitted.
    await expect(backend.invoke("dictionary_add", { entry: draft(" ", []) })).rejects.toThrow(
      "dictionary: 正确写法不能为空",
    );
    await expect(
      backend.invoke("dictionary_add", { entry: draft("x", []), historyId: "not-a-uuid" }),
    ).rejects.toThrow("id must be a UUID");
    await expect(backend.invoke("dictionary_remove", { id: "nope" })).rejects.toThrow(
      "id must be a UUID",
    );
    expect(events).toHaveLength(3);
    // A clash with the list: an error event, the list unchanged.
    await backend.invoke("dictionary_add", { entry: draft("voltip", []) });
    await backend.invoke("dictionary_add", { entry: draft("World", ["谷歌IDR"]) });
    expect(errors(events)).toEqual([
      "dictionary: 词典里已有「Voltip」",
      "dictionary: 「谷歌IDR」已是「good idea」的误识别写法",
    ]);
    expect(backend.peek().dictionary).toHaveLength(2);
    // Update keeps the id, the source and the creation time.
    tick(500);
    await backend.invoke("dictionary_update", {
      id: voltip.id,
      entry: draft("Voltip", ["沃提普", "volt ip"], false),
    });
    expect(backend.peek().dictionary[0]).toMatchObject({
      id: voltip.id,
      heard_as: ["沃提普", "volt ip"],
      enabled: false,
      created_at_ms: T0,
      updated_at_ms: T0 + 1500,
    });
    const unknown = "11111111-1111-4111-8111-111111111111";
    await backend.invoke("dictionary_update", { id: unknown, entry: draft("x", []) });
    await backend.invoke("dictionary_remove", { id: unknown });
    // Reorder takes exactly every id.
    await backend.invoke("dictionary_reorder", { ids: [good.id, voltip.id] });
    expect(backend.peek().dictionary.map((e) => e.term)).toEqual(["good idea", "Voltip"]);
    await backend.invoke("dictionary_reorder", { ids: [good.id] });
    await backend.invoke("dictionary_reorder", { ids: [good.id, good.id] });
    await backend.invoke("dictionary_reorder", { ids: [good.id, unknown] });
    await backend.invoke("dictionary_remove", { id: good.id });
    expect(backend.peek().dictionary.map((e) => e.term)).toEqual(["Voltip"]);
    expect(errors(events).slice(2)).toEqual([
      `dictionary: 没有 id 为 ${unknown} 的词条`,
      `dictionary: 没有 id 为 ${unknown} 的词条`,
      "dictionary: 新的顺序必须恰好包含现有的全部词条",
      "dictionary: 新的顺序必须恰好包含现有的全部词条",
      "dictionary: 新的顺序必须恰好包含现有的全部词条",
    ]);
    backend.destroy();
  });

  it("regression: rule commands and the TOML import merge or replace all or nothing and the export is the core format", async () => {
    const backend = new MockBackend({ now: () => clock, history: [] });
    const events = collect(backend);
    await backend.invoke("rules_add", { rule: rule(" git push ", "给他push", "git push") });
    await backend.invoke("rules_add", {
      rule: rule("PR 编号", "\\bpr (\\d+)", "PR #$1", { kind: "regex", case_sensitive: false }),
    });
    await expect(
      backend.invoke("rules_add", { rule: rule("bad", "(", "", { kind: "regex" }) }),
    ).rejects.toThrow(/^rules: 规则「bad」：正则无法编译/);
    await backend.invoke("rules_add", { rule: rule("git push", "x", "y") });
    expect(errors(events)).toEqual(["rules: 已有名为「git push」的规则"]);
    const [git, pr] = backend.peek().rules;
    if (!git || !pr) throw new Error("two rules");
    expect(git.name).toBe("git push");
    tick(10);
    await backend.invoke("rules_update", {
      id: git.id,
      rule: rule("git push", "给他push", "git push --force"),
    });
    expect(backend.peek().rules[0]).toMatchObject({
      id: git.id,
      replacement: "git push --force",
      created_at_ms: T0,
      updated_at_ms: T0 + 10,
    });
    const unknown = "11111111-1111-4111-8111-111111111111";
    await backend.invoke("rules_update", { id: unknown, rule: rule("z", "z", "") });
    await backend.invoke("rules_remove", { id: unknown });
    await backend.invoke("rules_reorder", { ids: [git.id] });
    await backend.invoke("rules_reorder", { ids: [pr.id, git.id] });
    expect(backend.peek().rules.map((r) => r.name)).toEqual(["PR 编号", "git push"]);
    expect(errors(events).slice(1)).toEqual([
      `rules: 没有 id 为 ${unknown} 的规则`,
      `rules: 没有 id 为 ${unknown} 的规则`,
      "rules: 新的顺序必须恰好包含现有的全部规则",
    ]);
    // Export → the core's TOML; merge updates same-name rules in place and appends the rest.
    const exported = await backend.rulesExport();
    expect(exported).toContain("pattern = '\\bpr (\\d+)'");
    await backend.invoke("rules_import", {
      toml: 'version = 1\n[[rule]]\nname = "git push"\npattern = "推"\nreplacement = "push"\n[[rule]]\nname = "new"\npattern = "n"\n',
      mode: "merge",
    });
    expect(backend.peek().rules.map((r) => [r.name, r.pattern])).toEqual([
      ["PR 编号", "\\bpr (\\d+)"],
      ["git push", "推"],
      ["new", "n"],
    ]);
    expect(backend.peek().rules[1]?.id).toBe(git.id);
    // A bad file rejects the call; the list stays as it was.
    await expect(
      backend.invoke("rules_import", { toml: "version = 2\n", mode: "replace" }),
    ).rejects.toThrow("rules: 不支持的 version = 2（应为 1）");
    expect(backend.peek().rules).toHaveLength(3);
    // Replace: the file is the whole list (the exported text round-trips).
    await backend.invoke("rules_import", { toml: exported, mode: "replace" });
    expect(backend.peek().rules.map((r) => r.name)).toEqual(["PR 编号", "git push"]);
    expect(backend.peek().rules[1]?.replacement).toBe("git push --force");
    // A merge that would pass the cap is an error event, nothing is added.
    const full = Array.from({ length: 199 }, (_, i) => `[[rule]]\nname = "r${i}"\npattern = "p"`);
    await backend.invoke("rules_import", {
      toml: ["version = 1", ...full].join("\n"),
      mode: "merge",
    });
    expect(errors(events).at(-1)).toBe("rules: 规则最多 200 条");
    expect(backend.peek().rules).toHaveLength(2);
    await backend.invoke("rules_remove", { id: backend.peek().rules[0]?.id ?? "" });
    expect(backend.peek().rules).toHaveLength(1);
    backend.destroy();
  });

  it("regression: a mock take corrects the transcript with the dictionary and runs the rules last and records what fired and an emptied text is no speech", async () => {
    const backend = new MockBackend({ now: () => clock, history: [] });
    await backend.invoke("dictionary_add", { entry: draft("Helper", ["helper"]) });
    await backend.invoke("rules_add", { rule: rule("代码", "逻辑", "代码") });
    await backend.invoke("rules_add", { rule: rule("off", "复用", "x", { enabled: false }) });
    const [helper] = backend.peek().dictionary;
    const [code] = backend.peek().rules;
    const run = async () => {
      await backend.invoke("dictation_start");
      tick(MOCK_MIC_READY_MS);
      tick(1000);
      await backend.invoke("dictation_stop");
      tick(MOCK_ASR_MS);
      tick(MOCK_REFINE_MS);
    };
    await run();
    const done = backend.peek().dictation.phase;
    expect(done.phase === "done" && [done.raw_text, done.text]).toEqual([
      MOCK_DICTATION_RAW,
      "把这段代码抽成一个 Helper，然后在 session_assembly 里复用。",
    ]);
    expect(backend.peek().history_recent[0]?.vocabulary).toEqual({
      corrections: [{ id: helper?.id, count: 1 }],
      rules: [{ id: code?.id, count: 1 }],
    });
    tick(MOCK_DICTATION_DWELL_MS);
    // Refine off: the corrected transcript itself goes through the rules.
    await backend.invoke("settings_set_engines", {
      engines: { ...defaultEngineSettings(), refine_enabled: false },
    });
    await run();
    const raw = backend.peek().dictation.phase;
    expect(raw.phase === "done" && raw.text).toBe(
      "把这段代码抽成一个 Helper 然后在 session assembly 里复用",
    );
    tick(MOCK_DICTATION_DWELL_MS);
    // A rule that deletes everything: nothing to insert, no history row.
    await backend.invoke("rules_add", { rule: rule("all", ".+", "", { kind: "regex" }) });
    const rows = backend.peek().history_recent.length;
    await run();
    expect(backend.peek().dictation.phase).toEqual({
      phase: "failed",
      message: MOCK_NO_SPEECH,
      code: "no_speech",
    });
    expect(backend.peek().history_recent).toHaveLength(rows);
    tick(MOCK_DICTATION_DWELL_MS);
    expect(backend.peek().dictation.phase).toEqual({ phase: "idle" });
    // Nothing fired: the row has no vocabulary key.
    const plain = new MockBackend({ now: () => clock, history: [] });
    await plain.invoke("dictation_start");
    tick(MOCK_MIC_READY_MS + 500);
    await plain.invoke("dictation_stop");
    tick(MOCK_ASR_MS + MOCK_REFINE_MS);
    const row = plain.peek().history_recent[0];
    expect(row?.text).toBe(MOCK_DICTATION_TEXT);
    expect(Object.hasOwn(row ?? {}, "vocabulary")).toBe(false);
    plain.destroy();
    backend.destroy();
  });

  it("regression: vocabularyPreview answers with the core semantics and seeded lists are kept, and the phone keeps its own lists", async () => {
    const seeded = new MockBackend({ now: () => clock, history: [] });
    await seeded.invoke("dictionary_add", { entry: draft("good idea", ["谷歌IDR"]) });
    const dictionary = seeded.peek().dictionary;
    const backend = new MockBackend({ now: () => clock, history: [], dictionary });
    expect(backend.peek().dictionary).toEqual(dictionary);
    const preview = await backend.vocabularyPreview("一个谷歌IDR的app", {
      rule: rule("app", "app", "App"),
    });
    expect(preview).toEqual({
      corrected: "一个good idea的app",
      output: "一个good idea的App",
      corrections: [{ id: dictionary[0]?.id, count: 1 }],
      rules: [{ id: NIL_ID, count: 1 }],
    });
    await expect(
      backend.vocabularyPreview("x", { rule: rule("r", "(", "", { kind: "regex" }) }),
    ).rejects.toThrow(/正则无法编译/);
    // User decision 2026-10-01: the phone keeps its own dictionary and rules (it refused every
    // vocabulary command before).
    const phone = new MockBackend({ role: "phone", dictionary, rules: [] });
    expect(phone.peek().dictionary).toEqual(dictionary);
    await phone.invoke("dictionary_add", { entry: draft("a", []) });
    expect(phone.peek().dictionary.map((e) => e.term)).toContain("a");
    expect((await phone.vocabularyPreview("x")).output).toBe("x");
    expect(await phone.rulesExport()).toContain("version = 1");
    seeded.destroy();
    backend.destroy();
    phone.destroy();
  });
});

describe("MockBackend scenes and context (docs/dictation.md section 18)", () => {
  const T0 = 1_758_700_000_000;
  let clock = T0;
  beforeEach(() => {
    clock = T0;
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const tick = (ms: number) => {
    clock += ms;
    vi.advanceTimersByTime(ms);
  };
  const scene = (
    name: string,
    apps: string[],
    overrides: SceneDraft["overrides"] = {},
  ): SceneDraft => ({
    name,
    enabled: true,
    match: { apps, title_contains: [] },
    overrides,
  });
  const errors = (events: UiEvent[]) =>
    events.flatMap((e) => (e.type === "error" ? [e.message] : []));
  const take = async (backend: MockBackend) => {
    await backend.invoke("dictation_start");
    tick(MOCK_MIC_READY_MS);
    tick(1000);
    await backend.invoke("dictation_stop");
    tick(MOCK_ASR_MS);
    tick(MOCK_REFINE_MS);
  };

  it("regression: a scene's streaming mode that cannot stream names the mode it asks for and why (docs/dictation.md §18.4)", async () => {
    // The review of 边说边输入, 2026-11-23: every note said 「场景要求边说边识别」, also for 边说边输入,
    // and a fallback model standing in read 「实时预览未就绪」. As the core writes it now
    // (engine.rs `regression_a_scenes_fallback_names_its_mode_and_the_stand_in`).
    expect(MOCK_SCENE_MODE_NOT_READY).toBe(
      "场景要求「边说边识别」，但说话时没有识别结果（实时预览已关闭或「实时预览」模型未下载），本次按整段输出处理",
    );
    expect(mockSceneModeFallback("live_inject", "stand_in")).toBe(
      "场景要求「边说边输入」，但当前使用的备用模型只能整段识别，本次按整段输出处理",
    );
    expect(mockSceneModeFallback("live_inject", "no_streaming")).toBe(
      "场景要求「边说边输入」，但此设备不支持实时识别，本次按整段输出处理",
    );
    const noteOf = async (backend: MockBackend, output_mode: "streaming_final" | "live_inject") => {
      await backend.invoke("scenes_add", { scene: scene("流式", ["slack"], { output_mode }) });
      backend.setForegroundApp({ id: "slack", name: "Slack" });
      await take(backend);
      const done = backend.peek().dictation.phase;
      backend.destroy();
      return done.phase === "done" ? [done.mode, done.live_error] : done.phase;
    };
    // Nothing recognises the take while it is spoken: the mode the scene asks for, and why.
    expect(await noteOf(new MockBackend({ now: () => clock, history: [] }), "live_inject")).toEqual(
      ["whole_take", mockSceneModeFallback("live_inject", "not_ready")],
    );
    // The realtime model's quota is used up and a model taking whole recordings stands in: the
    // Live preview model being there changes nothing.
    const standIn = new MockBackend({
      now: () => clock,
      history: [],
      providerKeys: [{ provider: "aliyun", kind: "asr" }],
      models: {
        [MOCK_STREAMING_MODEL_ID]: {
          kind: "installed",
          path: `${MOCK_MODELS_ROOT}/${MOCK_STREAMING_MODEL_ID}`,
          installed_at: 1_758_600_000,
        },
      },
      settings: {
        engines: {
          ...defaultEngineSettings(),
          asr_provider: "aliyun",
          asr_fallback: {
            enabled: true,
            models: [{ provider: "aliyun", model: "qwen-audio-3.1-asr-flash" }],
          },
        },
      },
    });
    standIn.simulateQuotaExhausted("asr", clock + 86_400_000);
    expect(standIn.peek().engines).toMatchObject({ live_ready: false, live_source: "local" });
    expect(await noteOf(standIn, "live_inject")).toEqual([
      "whole_take",
      "场景要求「边说边输入」，但当前使用的备用模型只能整段识别，本次按整段输出处理",
    ]);
    // A fallback model stands in for the built-in service (2026-11-24) and nothing previews: the
    // note names the fallback model too, not the preview (the core's `SceneFallback::StandIn`).
    const builtIn = new MockBackend({
      now: () => clock,
      history: [],
      providerKeys: [{ provider: "groq", kind: "asr" }],
      builtIn: { asr: { model: "Qwen/Qwen3-ASR-1.7B", key: true, preview: true } },
      settings: {
        engines: {
          ...defaultEngineSettings(),
          asr_fallback: {
            enabled: true,
            models: [{ provider: "groq", model: "whisper-large-v3" }],
          },
        },
      },
    });
    builtIn.simulateQuotaExhausted("asr", clock + 86_400_000);
    expect(builtIn.peek().engines).toMatchObject({ live_ready: false, live_source: "cloud" });
    expect(await noteOf(builtIn, "streaming_final")).toEqual([
      "whole_take",
      "场景要求「边说边识别」，但当前由备用模型代替内置服务，本次按整段输出处理",
    ]);
    // The review of the MedASR branch, 2026-11-30: on a local model that takes whole recordings
    // only (§10.10) the note named a fallback model, while the core named the device; both name
    // the model now (engine.rs
    // `regression_a_streaming_scene_on_a_whole_take_only_model_says_the_model_is_why`). The Live
    // preview model is there and previews.
    expect(mockSceneModeFallback("live_inject", "whole_take_model")).toBe(
      "场景要求「边说边输入」，但当前的本地模型只能整段识别，本次按整段输出处理",
    );
    const installed = (id: string) => ({
      kind: "installed" as const,
      path: `${MOCK_MODELS_ROOT}/${id}`,
      installed_at: 1_758_600_000,
    });
    const medasr = new MockBackend({
      now: () => clock,
      history: [],
      models: {
        [MOCK_STREAMING_MODEL_ID]: installed(MOCK_STREAMING_MODEL_ID),
        [MOCK_MEDICAL_MODEL_ID]: installed(MOCK_MEDICAL_MODEL_ID),
      },
      settings: {
        engines: {
          ...defaultEngineSettings(),
          asr_provider: "local",
          local_model: MOCK_MEDICAL_MODEL_ID,
          local_preview: true,
        },
      },
    });
    expect(medasr.peek().engines).toMatchObject({ live_ready: true, live_source: "local" });
    expect(await noteOf(medasr, "live_inject")).toEqual([
      "whole_take",
      "场景要求「边说边输入」，但当前的本地模型只能整段识别，本次按整段输出处理",
    ]);
  });

  it("regression: scene commands behave like the core: drafts wrong on their own reject the call and list clashes are error events with the list kept", async () => {
    const backend = new MockBackend({ now: () => clock, history: [] });
    // The desktop's list always holds the built-in scenes (§18.10); the user's come before them.
    const mine = () => backend.peek().scenes.filter((s) => s.builtin === undefined);
    const builtinIds = () =>
      backend.peek().scenes.flatMap((s) => (s.builtin === undefined ? [] : [s.id]));
    expect(mine()).toEqual([]);
    const events = collect(backend);
    await backend.invoke("scenes_add", { scene: scene(" 聊天 ", ["Slack.exe", "slack"]) });
    tick(1000);
    await backend.invoke("scenes_add", {
      scene: scene("代码", ["code"], { refine_enabled: false }),
    });
    const [chat, code] = mine();
    if (!chat || !code) throw new Error("two scenes");
    expect(chat).toMatchObject({ name: "聊天", match: { apps: ["slack"] }, created_at_ms: T0 });
    expect(code.overrides).toEqual({ refine_enabled: false });
    await expect(backend.invoke("scenes_add", { scene: scene("x", []) })).rejects.toThrow(
      "scenes: 场景「x」至少要有一个应用",
    );
    await expect(backend.invoke("scenes_remove", { id: "nope" })).rejects.toThrow(
      "id must be a UUID",
    );
    await backend.invoke("scenes_add", { scene: scene("聊天", ["wechat"]) });
    expect(errors(events)).toEqual(["scenes: 已有名为「聊天」的场景"]);
    tick(10);
    await backend.invoke("scenes_update", {
      id: chat.id,
      scene: { ...scene("聊天", ["slack"]), enabled: false },
    });
    expect(mine()[0]).toMatchObject({
      id: chat.id,
      enabled: false,
      created_at_ms: T0,
      updated_at_ms: T0 + 1010,
    });
    const unknown = "11111111-1111-4111-8111-111111111111";
    await backend.invoke("scenes_update", { id: unknown, scene: scene("z", ["z"]) });
    await backend.invoke("scenes_remove", { id: unknown });
    await backend.invoke("scenes_reorder", { ids: [code.id] });
    await backend.invoke("scenes_reorder", { ids: [code.id, chat.id, ...builtinIds()] });
    expect(mine().map((s) => s.name)).toEqual(["代码", "聊天"]);
    expect(errors(events).slice(1)).toEqual([
      `scenes: 没有 id 为 ${unknown} 的场景`,
      `scenes: 没有 id 为 ${unknown} 的场景`,
      "scenes: 新的顺序必须恰好包含现有的全部场景",
    ]);
    await backend.invoke("scenes_remove", { id: code.id });
    expect(mine().map((s) => s.name)).toEqual(["聊天"]);
    await backend.invoke("settings_set_context_sharing", { appName: false, windowTitle: true });
    expect(backend.peek().settings.context_sharing).toEqual({
      app_name: false,
      window_title: true,
    });
    backend.destroy();
  });

  it("regression: the fake probe picks the scene of a take: its refine switch and output mode apply to that take only, the status and the history carry the context, recent apps follow the history", async () => {
    const backend = new MockBackend({ now: () => clock, history: [] });
    await backend.invoke("scenes_add", {
      scene: scene("代码", ["code"], { refine_enabled: false }),
    });
    await backend.invoke("scenes_add", {
      scene: scene("流式", ["slack"], { output_mode: "streaming_final" }),
    });
    const [code] = backend.peek().scenes;
    // No answer: no context, no scene, the globals refine.
    await take(backend);
    let done = backend.peek().dictation;
    expect(done.context).toBeUndefined();
    expect(done.phase.phase === "done" && done.phase.refined).toBe(true);
    expect(backend.peek().history_recent[0]?.app).toBeUndefined();
    tick(MOCK_DICTATION_DWELL_MS);
    // In Code: the scene switches refining off; the listening status already names it.
    // The probe's id is kept normalised, like the core's `ForegroundApp::sanitized`.
    backend.setForegroundApp({ id: "Code.exe", name: " Code\n", title: "main.rs" });
    await backend.invoke("dictation_start");
    const listening = backend.peek().dictation;
    expect(listening.phase.phase).toBe("listening");
    expect(listening.context).toEqual({
      app: { id: "code", name: "Code" },
      scene: { id: code?.id, name: "代码" },
    });
    tick(MOCK_MIC_READY_MS + 1000);
    await backend.invoke("dictation_stop");
    tick(MOCK_ASR_MS);
    done = backend.peek().dictation;
    expect(done.phase.phase === "done" && [done.phase.refined, done.phase.text]).toEqual([
      false,
      MOCK_DICTATION_RAW,
    ]);
    expect(done.context?.scene?.name).toBe("代码");
    expect(backend.peek().history_recent[0]).toMatchObject({
      app: { id: "code", name: "Code" },
      scene: { id: code?.id, name: "代码" },
      refined: false,
    });
    tick(MOCK_DICTATION_DWELL_MS);
    expect(backend.peek().dictation).toEqual({
      session: 2,
      phase: { phase: "idle" },
      kind: "dictation",
    });
    // A scene's streaming mode without the streaming model: a whole take that says why.
    backend.setForegroundApp({ id: "slack", name: "Slack" });
    await take(backend);
    const streamed = backend.peek().dictation.phase;
    expect(streamed.phase === "done" && [streamed.mode, streamed.live_error]).toEqual([
      "whole_take",
      MOCK_SCENE_MODE_NOT_READY,
    ]);
    tick(MOCK_DICTATION_DWELL_MS);
    // An app no scene names: a context without a scene, the globals.
    backend.setForegroundApp({ id: "winword", name: "WINWORD" });
    await take(backend);
    const plain = backend.peek().dictation;
    expect(plain.context).toEqual({ app: { id: "winword", name: "WINWORD" } });
    expect(plain.phase.phase === "done" && plain.phase.refined).toBe(true);
    expect(await backend.recentApps()).toEqual([
      { id: "winword", name: "WINWORD" },
      { id: "slack", name: "Slack" },
      { id: "code", name: "Code" },
    ]);
    // An id that normalises to nothing is no answer at all: no context.
    tick(MOCK_DICTATION_DWELL_MS);
    backend.setForegroundApp({ id: " .EXE ", name: "?" });
    await take(backend);
    expect(backend.peek().dictation.context).toBeUndefined();
    backend.destroy();
  });

  it("the desktop's list holds the built-in scenes like the core: off after the user's, not deleted or renamed, restored, with their term packs (section 18.10)", async () => {
    const mac = new MockBackend({
      now: () => clock,
      history: [],
      identity: { ...desktopIdentity(), platform: "macos" },
      scenes: [
        {
          id: "00000000-0000-4000-8000-000000000001",
          name: "聊天",
          enabled: true,
          match: { apps: ["slack"], title_contains: [] },
          overrides: {},
          created_at_ms: 1,
          updated_at_ms: 1,
        },
      ],
    });
    const scenes = mac.peek().scenes;
    expect(scenes.map((s) => s.builtin ?? s.name)).toEqual(["聊天", ...BUILTIN_SCENES]);
    expect(scenes.slice(1).every((s) => !s.enabled && s.name === s.builtin)).toBe(true);
    expect(scenes[1]?.match.apps).toContain("com.microsoft.vscode");
    mac.destroy();

    const backend = new MockBackend({ now: () => clock, history: [] });
    const events = collect(backend);
    const legal = backend.peek().scenes.find((s) => s.builtin === "legal");
    if (!legal) throw new Error("the 法律 scene");
    expect(legal.match.apps).toEqual([]);
    // A built-in scene may list no application; a scene of the user's may not.
    await backend.invoke("scenes_update", {
      id: legal.id,
      scene: {
        name: "legal",
        enabled: true,
        match: { apps: [], title_contains: [] },
        overrides: {},
      },
    });
    expect(backend.peek().scenes.find((s) => s.id === legal.id)).toMatchObject({
      enabled: true,
      overrides: {},
      builtin: "legal",
    });
    await backend.invoke("scenes_update", {
      id: legal.id,
      scene: {
        name: "法律",
        enabled: true,
        match: { apps: [], title_contains: [] },
        overrides: {},
      },
    });
    await backend.invoke("scenes_remove", { id: legal.id });
    await backend.invoke("scenes_add", { scene: scene("我的", ["code"]) });
    const mine = backend.peek().scenes[0];
    if (!mine) throw new Error("the user's scene");
    expect(mine.name).toBe("我的");
    await backend.invoke("scenes_update", { id: mine.id, scene: scene("我的", [" "]) });
    await backend.invoke("scenes_restore", { id: mine.id });
    expect(errors(events)).toEqual([
      "scenes: 内置场景不能改名",
      "scenes: 内置场景不能删除，可以关闭",
      "scenes: 场景「我的」至少要有一个应用",
      "scenes: 只有内置场景可以恢复默认",
    ]);
    // 恢复默认: the defaults back, the switch as it is.
    await backend.invoke("scenes_restore", { id: legal.id });
    const template = MOCK_BUILTIN_SCENES.find((r) => r.id === "legal")?.templates.windows;
    expect(backend.peek().scenes.find((s) => s.id === legal.id)).toMatchObject({
      enabled: true,
      match: template?.match,
      overrides: template?.overrides,
    });
    const packs = await backend.scenesBuiltin();
    expect(packs.map((p) => p.id)).toEqual([...BUILTIN_SCENES]);
    expect(packs.find((p) => p.id === "chat")?.terms).toEqual([]);
    expect(packs.find((p) => p.id === "coding")?.terms).toContain("Kubernetes");
    backend.destroy();
  });

  it("regression: docs/dictation.md §30.6: an enabled built-in scene with a term pack sends a glossary in its applications, with an empty dictionary", async () => {
    const backend = new MockBackend({ now: () => clock, history: [] });
    expect(backend.peek().dictionary).toEqual([]);
    expect(backend.peek().engines.glossary).toBe("empty");
    const builtin = (id: string) => {
      const found = backend.peek().scenes.find((s) => s.builtin === id);
      if (!found) throw new Error(id);
      return found;
    };
    const turn = async (id: string, enabled: boolean) => {
      const { name, match, overrides } = builtin(id);
      await backend.invoke("scenes_update", {
        id: builtin(id).id,
        scene: { name, enabled, match, overrides },
      });
    };
    // 聊天 has no term pack.
    await turn("chat", true);
    expect(backend.peek().engines.glossary).toBe("empty");
    await turn("coding", true);
    expect(backend.peek().engines.glossary).toBe("prompt");
    // A 试识别 sends the pack only for a recording made in the scene's application.
    const app = builtin("coding").match.apps[0];
    if (app === undefined) throw new Error("an application of 编程");
    const trial = async (recordedIn: string) => {
      const kept = new MockBackend({
        now: () => clock,
        history: [],
        scenes: backend.peek().scenes,
        audioCache: [
          {
            id: "r1",
            at_ms: T0,
            duration_ms: 3000,
            bytes: 96_044,
            app: { id: recordedIn, name: recordedIn },
            status: { kind: "cancelled" },
          },
        ],
      });
      await kept.invoke("recognition_trial");
      tick(MOCK_ASR_MS + MOCK_REFINE_MS);
      const result = kept.peek().recognition_trial;
      kept.destroy();
      return result?.state === "done" ? result.glossary_sent : undefined;
    };
    expect(await trial(app)).toBe(true);
    expect(await trial("notepad")).toBe(false);
    await turn("coding", false);
    expect(backend.peek().engines.glossary).toBe("empty");
    backend.destroy();
  });

  it("regression: the phone's scenes follow the core: built-in ones and its own without applications, and a pinned scene", async () => {
    // User decision 2026-10-01: the phone picks a take's scene on its talk card (it refused every
    // scene command before); a desktop's scene still names an application.
    const phone = new MockBackend({ role: "phone", scenes: [] });
    const builtins = phone.peek().scenes;
    expect(builtins.map((s) => s.builtin)).toEqual([...BUILTIN_SCENES]);
    expect(builtins.every((s) => s.match.apps.length === 0)).toBe(true);
    await phone.invoke("scenes_add", { scene: scene("会议", []) });
    const meeting = phone.peek().scenes.find((s) => s.name === "会议");
    expect(meeting?.match.apps).toEqual([]);
    await phone.invoke("settings_set_pinned_scene", { id: meeting?.id ?? null });
    expect(phone.peek().settings.pinned_scene).toBe(meeting?.id);
    await phone.invoke("settings_set_pinned_scene", { id: null });
    expect(phone.peek().settings.pinned_scene).toBeUndefined();
    expect(await phone.recentApps()).toEqual([]);
    expect((await phone.scenesBuiltin()).map((p) => p.id)).toEqual([...BUILTIN_SCENES]);
    phone.destroy();
    const desktop = new MockBackend({ scenes: [] });
    await expect(desktop.invoke("scenes_add", { scene: scene("会议", []) })).rejects.toThrow(
      "scenes: 场景「会议」至少要有一个应用",
    );
    desktop.destroy();
  });
});

describe("MockBackend presets (docs/dictation.md section 21)", () => {
  const T0 = 1_758_700_000_000;
  let clock = T0;
  beforeEach(() => {
    clock = T0;
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const tick = (ms: number) => {
    clock += ms;
    vi.advanceTimersByTime(ms);
  };
  const draft = (name: string, prompt = "整理成周报") => ({ name, prompt });
  const errors = (events: UiEvent[]) =>
    events.flatMap((e) => (e.type === "error" ? [e.message] : []));
  const take = async (backend: MockBackend) => {
    await backend.invoke("dictation_start");
    tick(MOCK_MIC_READY_MS);
    tick(1000);
    await backend.invoke("dictation_stop");
    tick(MOCK_ASR_MS);
    tick(MOCK_REFINE_MS);
  };
  const setPreset = (backend: MockBackend, refine_preset: string) =>
    backend.invoke("settings_set_engines", {
      engines: { ...backend.peek().settings.engines, refine_preset },
    });

  it("regression: preset commands behave like the core: drafts wrong on their own reject the call and list clashes are error events with the list kept", async () => {
    const backend = new MockBackend({ now: () => clock, history: [] });
    expect(backend.peek().presets).toEqual([]);
    const events = collect(backend);
    await backend.invoke("presets_add", { preset: draft(" 周报 ", " 整理成周报\r\n按项目分组 ") });
    const [weekly] = backend.peek().presets;
    if (!weekly) throw new Error("one preset");
    expect(weekly).toMatchObject({
      name: "周报",
      prompt: "整理成周报\n按项目分组",
      created_at_ms: T0,
      updated_at_ms: T0,
    });
    const refusals: [{ name: string; prompt: string }, string][] = [
      [draft(""), "presets: 预设名称不能为空"],
      [draft("a", "  "), "presets: 预设内容不能为空"],
      [draft("字".repeat(25)), "presets: 预设名称最多 24 个字符（当前 25）"],
      [draft("a", "x".repeat(4001)), "presets: 预设内容最多 4000 个字符（当前 4001）"],
      [draft("a\nb"), "presets: 预设名称不能包含换行或控制字符"],
      [draft("a", "x\u0007"), "presets: 预设内容不能包含控制字符"],
    ];
    for (const [preset, message] of refusals)
      await expect(backend.invoke("presets_add", { preset })).rejects.toThrow(message);
    await expect(backend.invoke("presets_remove", { id: "nope" })).rejects.toThrow(
      "id must be a UUID",
    );
    // Names are unique ignoring ASCII case, as the core compares them.
    await backend.invoke("presets_add", { preset: draft("Mail") });
    await backend.invoke("presets_add", { preset: draft("mail") });
    await backend.invoke("presets_add", { preset: draft("周报", "y") });
    expect(errors(events)).toEqual([
      "presets: 已有名为「Mail」的预设",
      "presets: 已有名为「周报」的预设",
    ]);
    tick(10);
    await backend.invoke("presets_update", { id: weekly.id, preset: draft("周报", "新的内容") });
    expect(backend.peek().presets[0]).toMatchObject({
      id: weekly.id,
      prompt: "新的内容",
      created_at_ms: T0,
      updated_at_ms: T0 + 10,
    });
    const unknown = "11111111-1111-4111-8111-111111111111";
    await backend.invoke("presets_update", { id: unknown, preset: draft("z") });
    await backend.invoke("presets_remove", { id: unknown });
    expect(errors(events).slice(2)).toEqual([
      `presets: 没有 id 为 ${unknown} 的预设`,
      `presets: 没有 id 为 ${unknown} 的预设`,
    ]);
    await backend.invoke("presets_remove", { id: weekly.id });
    expect(backend.peek().presets.map((p) => p.name)).toEqual(["Mail"]);
    for (let n = backend.peek().presets.length; n < MAX_PRESETS; n += 1)
      await backend.invoke("presets_add", { preset: draft(`预设 ${n}`) });
    await backend.invoke("presets_add", { preset: draft("再多一个") });
    expect(backend.peek().presets).toHaveLength(MAX_PRESETS);
    expect(errors(events).at(-1)).toBe(`presets: 自定义预设最多 ${MAX_PRESETS} 个`);
    backend.destroy();
  });

  it("regression: a take refines with the preset of its start: the status names it from processing to idle, the history records it, a custom preset that is gone is 校对, a scene's preset wins", async () => {
    const backend = new MockBackend({ now: () => clock, history: [] });
    await backend.invoke("presets_add", { preset: draft("周报") });
    const [weekly] = backend.peek().presets;
    if (!weekly) throw new Error("one preset");
    await setPreset(backend, weekly.id);
    await backend.invoke("dictation_start");
    expect(backend.peek().dictation.preset).toBeUndefined();
    tick(MOCK_MIC_READY_MS + 1000);
    // Switched mid-take: the next take refines with it, this one keeps the preset of its start.
    await setPreset(backend, "notes");
    await backend.invoke("dictation_stop");
    const named = { id: weekly.id, name: "周报" };
    expect(backend.peek().dictation.preset).toEqual(named);
    tick(MOCK_ASR_MS);
    expect(backend.peek().dictation.phase).toMatchObject({
      phase: "processing",
      stage: "refining",
    });
    tick(MOCK_REFINE_MS);
    expect(backend.peek().dictation.preset).toEqual(named);
    expect(backend.peek().history_recent[0]?.preset).toEqual(named);
    tick(MOCK_DICTATION_DWELL_MS);
    expect(backend.peek().dictation.preset).toBeUndefined();
    await take(backend);
    expect(backend.peek().history_recent[0]?.preset).toEqual({ id: "notes", name: "要点整理" });
    tick(MOCK_DICTATION_DWELL_MS);
    // A custom preset that is gone refines with 校对, and the history says so.
    await setPreset(backend, weekly.id);
    await backend.invoke("presets_remove", { id: weekly.id });
    await take(backend);
    expect(backend.peek().history_recent[0]?.preset).toEqual({ id: "proofread", name: "校对" });
    tick(MOCK_DICTATION_DWELL_MS);
    // A scene's preset wins over the engines'; a take the scene does not refine names none.
    await backend.invoke("scenes_add", {
      scene: {
        name: "代码",
        enabled: true,
        match: { apps: ["code"], title_contains: [] },
        overrides: { refine_preset: "formal" },
      },
    });
    await backend.invoke("scenes_add", {
      scene: {
        name: "聊天",
        enabled: true,
        match: { apps: ["slack"], title_contains: [] },
        overrides: { refine_enabled: false, refine_preset: "chat" },
      },
    });
    backend.setForegroundApp({ id: "code", name: "Code" });
    await take(backend);
    expect(backend.peek().history_recent[0]?.preset).toEqual({ id: "formal", name: "书面语" });
    tick(MOCK_DICTATION_DWELL_MS);
    backend.setForegroundApp({ id: "slack", name: "Slack" });
    await take(backend);
    expect(backend.peek().history_recent[0]).toMatchObject({ refined: false });
    expect(backend.peek().history_recent[0]?.preset).toBeUndefined();
    expect(backend.peek().dictation.preset).toBeUndefined();
    backend.destroy();
  });

  it("试运行 answers by id with the canned clean-up, refuses arguments the bridge refuses, and fails at once without a clean-up", async () => {
    const backend = new MockBackend({ now: () => clock, history: [] });
    const events = collect(backend);
    const answers = () => events.flatMap((e) => (e.type === "preset_try" ? [e] : []));
    const sample = MOCK_PRESET_SAMPLES.proofread;
    if (!sample) throw new Error("the 校对 example");
    await backend.invoke("presets_try", {
      id: 1,
      preset: "proofread",
      prompt: null,
      text: ` ${sample.input} `,
    });
    expect(answers()).toEqual([]);
    tick(MOCK_REFINE_MS);
    expect(answers()).toEqual([
      {
        type: "preset_try",
        id: 1,
        outcome: {
          status: "ok",
          text: sample.output,
          latency_ms: MOCK_REFINE_MS,
          model: MOCK_ENGINE_BUILTIN.refine_model,
        },
      },
    ]);
    await backend.invoke("presets_try", {
      id: 2,
      preset: null,
      prompt: "整理一下",
      text: "嗯今天下午开会",
    });
    tick(MOCK_REFINE_MS);
    expect(answers()[1]).toMatchObject({
      id: 2,
      outcome: { status: "ok", text: "今天下午开会。" },
    });
    expect(backend.peek().history_recent).toEqual([]);
    const refusals: [PresetsTryArgs, string][] = [
      [
        { id: 3, preset: null, prompt: null, text: "x" },
        "presets: 试运行需要一个预设或一段预设内容",
      ],
      [
        { id: 3, preset: "notes", prompt: "x", text: "x" },
        "presets: 试运行需要一个预设或一段预设内容",
      ],
      [{ id: 3, preset: "casual", prompt: null, text: "x" }, "presets: 没有名为「casual」的预设"],
      [{ id: 3, preset: null, prompt: " ", text: "x" }, "presets: 预设内容不能为空"],
      [{ id: 3, preset: "notes", prompt: null, text: "  " }, "presets: 请输入要试运行的文字"],
      [
        { id: 3, preset: "notes", prompt: null, text: "字".repeat(2001) },
        "presets: 试运行的文字最多 2000 个字符（当前 2001）",
      ],
    ];
    for (const [args, message] of refusals)
      await expect(backend.invoke("presets_try", args)).rejects.toThrow(message);
    backend.destroy();
    const bare = new MockBackend({ now: () => clock, history: [], builtIn: {} });
    const bareEvents = collect(bare);
    await bare.invoke("presets_try", { id: 9, preset: "chat", prompt: null, text: "你好" });
    expect(bareEvents).toContainEqual({
      type: "preset_try",
      id: 9,
      outcome: { status: "failed", reason: PRESET_TRY_UNCONFIGURED },
    });
    bare.destroy();
  });

  it("presetsBuiltin answers the shell's texts in the interface's order, on the phone too", async () => {
    const backend = new MockBackend();
    const texts = await backend.presetsBuiltin();
    expect(texts.map((t) => t.id)).toEqual([...BUILTIN_PRESETS]);
    // The confirmed examples of docs/dictation.md §21 are the bodies' own.
    for (const [id, sample] of Object.entries(MOCK_PRESET_SAMPLES)) {
      const body = texts.find((t) => t.id === id)?.prompt ?? "";
      expect(body).toContain(`输入：${sample.input}\n输出：${sample.output}`);
    }
    backend.destroy();
    // User decision 2026-10-01: the phone has its own presets (they were refused before), and it
    // opens the project's pages in its browser.
    const phone = new MockBackend({ role: "phone", presets: [] });
    expect(phone.peek().presets).toEqual([]);
    await phone.invoke("presets_add", { preset: draft("a") });
    expect(phone.peek().presets.map((p) => p.name)).toEqual(["a"]);
    expect((await phone.presetsBuiltin()).map((t) => t.id)).toEqual([...BUILTIN_PRESETS]);
    await phone.projectLinkOpen("source");
    expect(phone.linksOpened).toEqual(["source"]);
    phone.destroy();
  });
});

describe("MockBackend voice edit (section 19)", () => {
  const T0 = 1_758_700_000_000;
  let clock = T0;
  beforeEach(() => {
    clock = T0;
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const tick = (ms: number) => {
    clock += ms;
    vi.advanceTimersByTime(ms);
  };
  const editEdge = (backend: MockBackend, pressed: boolean, source: "hotkey" | "cli" = "hotkey") =>
    backend.invoke("hotkey_edge", { pressed, source, purpose: "edit" });
  const SELECTION = "大家好，会议改到周四十点哈";
  const phases = (events: UiEvent[]) =>
    events.flatMap((e) =>
      e.type === "dictation"
        ? [`${e.kind}:${e.phase.phase}${e.phase.phase === "processing" ? `/${e.phase.stage}` : ""}`]
        : [],
    );

  it("regression: the edit key copies the selection and rewrites it by the instruction and records an edit row; the rules never run on the rewrite and the output mode does not apply", async () => {
    const backend = new MockBackend({ now: () => clock, history: [] });
    const events = collect(backend);
    backend.setSelection(SELECTION);
    // A rule that would change the rewrite (各位 → 诸位) and a streaming output mode: neither applies.
    await backend.invoke("rules_add", {
      rule: {
        name: "各位",
        kind: "literal",
        pattern: "各位",
        replacement: "诸位",
        case_sensitive: true,
        enabled: true,
      },
    });
    await backend.invoke("settings_set_engines", {
      engines: { ...defaultEngineSettings(), output_mode: "streaming_final" },
    });
    await editEdge(backend, true);
    expect(backend.peek().dictation).toMatchObject({
      session: 1,
      kind: "edit",
      phase: { phase: "listening", ready: false },
    });
    tick(MOCK_COPY_MS);
    tick(MOCK_MIC_READY_MS);
    tick(1000);
    await editEdge(backend, false);
    tick(MOCK_ASR_MS);
    tick(MOCK_REFINE_MS);
    tick(MOCK_FINALIZE_MS);
    expect(phases(events)).toEqual([
      "edit:listening",
      "edit:listening",
      "edit:processing/transcribing",
      "edit:processing/refining",
      "edit:processing/inserting",
      "edit:done",
    ]);
    const done = backend.peek().dictation.phase;
    expect(done).toMatchObject({
      phase: "done",
      text: MOCK_EDIT_TEXT,
      raw_text: MOCK_EDIT_INSTRUCTION,
      chars: Array.from(MOCK_EDIT_TEXT).length,
      via: "paste",
      refined: true,
      mode: "whole_take",
    });
    const [row] = backend.peek().history_recent;
    expect(row).toMatchObject({
      kind: "edit",
      edit: { instruction: MOCK_EDIT_INSTRUCTION, selection: SELECTION },
      text: MOCK_EDIT_TEXT,
      raw_text: MOCK_EDIT_INSTRUCTION,
      refined: true,
      mode: "whole_take",
    });
    expect(row?.vocabulary).toBeUndefined();
    // The status keeps the last take's kind through the dwell.
    tick(MOCK_DICTATION_DWELL_MS);
    expect(backend.peek().dictation).toEqual({
      session: 1,
      phase: { phase: "idle" },
      kind: "edit",
    });
    // The next dictation is a dictation again.
    await backend.invoke("dictation_start");
    expect(backend.peek().dictation.kind).toBe("dictation");
    backend.destroy();
  });

  // #299: the built-in limit used to reject a personal API's 2,001-character edit too.
  it("regression: personal voice edits keep the whole long selection and copy the rewrite", async () => {
    const backend = new MockBackend({
      now: () => clock,
      history: [],
      providerKeys: [{ provider: "deepseek", kind: "llm" }],
      settings: { engines: { ...defaultEngineSettings(), llm_provider: "deepseek" } },
    });
    const text = "字".repeat(MAX_EDIT_SELECTION_CHARS) + "🧭";
    backend.setSelection(text);
    await editEdge(backend, true);
    tick(MOCK_COPY_MS + MOCK_MIC_READY_MS + 1000);
    expect(backend.peek().dictation.phase.phase).toBe("listening");
    await editEdge(backend, false);
    tick(MOCK_ASR_MS + MOCK_REFINE_MS + MOCK_FINALIZE_MS);
    expect(backend.peek().dictation.phase).toMatchObject({ phase: "done", via: "clipboard" });
    expect(backend.peek().history_recent[0]?.edit?.selection).toBe(text);
    backend.destroy();
  });

  it("regression: nothing selected or a selection over the limit or a missing refine key is refused like the core before anything is recorded", async () => {
    const backend = new MockBackend({ now: () => clock, history: [] });
    // Nothing selected (the default): refused right after the copy, while still listening.
    await editEdge(backend, true);
    expect(backend.peek().dictation.phase.phase).toBe("listening");
    tick(MOCK_COPY_MS);
    expect(backend.peek().dictation).toMatchObject({
      kind: "edit",
      phase: { phase: "failed", code: "no_selection", message: MOCK_NO_SELECTION },
    });
    // The release that follows does nothing.
    await editEdge(backend, false);
    expect(backend.peek().dictation.phase.phase).toBe("failed");
    backend.setSelection("   ");
    await editEdge(backend, true);
    tick(MOCK_COPY_MS);
    expect(backend.peek().dictation.phase).toMatchObject({ code: "no_selection" });
    await editEdge(backend, false);
    backend.setSelection("字".repeat(MAX_EDIT_SELECTION_CHARS + 1));
    await editEdge(backend, true);
    tick(MOCK_COPY_MS);
    const long = backend.peek().dictation.phase;
    expect(long).toMatchObject({ phase: "failed", code: "selection_too_long" });
    expect(long.phase === "failed" && long.message).toContain(String(MAX_EDIT_SELECTION_CHARS + 1));
    await editEdge(backend, false);
    // Exactly at the limit is fine.
    backend.setSelection("字".repeat(MAX_EDIT_SELECTION_CHARS));
    await editEdge(backend, true);
    tick(MOCK_COPY_MS);
    expect(backend.peek().dictation.phase.phase).toBe("listening");
    await backend.invoke("dictation_cancel");
    expect(backend.peek().dictation.phase.phase).toBe("cancelled");
    tick(MOCK_ASR_MS + MOCK_REFINE_MS + MOCK_FINALIZE_MS);
    expect(backend.peek().history_recent).toEqual([]);
    backend.destroy();
    // No clean-up provider ready: refused at the press, the microphone never opens.
    const keyless = new MockBackend({
      now: () => clock,
      history: [],
      settings: { engines: { ...defaultEngineSettings(), llm_provider: "groq" } },
    });
    const events = collect(keyless);
    keyless.setSelection(SELECTION);
    await editEdge(keyless, true);
    expect(phases(events)).toEqual(["edit:failed"]);
    expect(keyless.peek().dictation.phase).toEqual({
      phase: "failed",
      message: MOCK_EDIT_UNAVAILABLE,
      code: "edit_unavailable",
    });
    keyless.destroy();
  });

  it("regression: the edit key with a terminal in front is refused before the copy and the microphone and nothing is recorded on Windows and Linux but not on macOS", async () => {
    for (const [platform, id] of [
      ["windows", "WindowsTerminal.exe"],
      ["linux", "gnome-terminal-server"],
    ] as const) {
      const backend = new MockBackend({
        now: () => clock,
        history: [],
        identity: { ...desktopIdentity(), platform },
        foregroundApp: { id, name: "Terminal" },
      });
      const events = collect(backend);
      backend.setSelection(SELECTION);
      await editEdge(backend, true);
      expect(phases(events)).toEqual(["edit:listening", "edit:failed"]);
      expect(backend.peek().dictation.phase).toEqual({
        phase: "failed",
        message: MOCK_EDIT_IN_TERMINAL,
        code: "edit_in_terminal",
      });
      await editEdge(backend, false);
      tick(MOCK_COPY_MS + MOCK_MIC_READY_MS + MOCK_ASR_MS + MOCK_REFINE_MS + MOCK_FINALIZE_MS);
      expect(phases(events)).toEqual(["edit:listening", "edit:failed"]);
      expect(backend.peek().history_recent).toEqual([]);
      backend.destroy();
    }
    // macOS copies with Cmd+C: Terminal is no hazard there, and an editor anywhere goes through.
    for (const [platform, id] of [
      ["macos", "com.apple.Terminal"],
      ["windows", "Code.exe"],
    ] as const) {
      const backend = new MockBackend({
        now: () => clock,
        history: [],
        identity: { ...desktopIdentity(), platform },
        foregroundApp: { id, name: "App" },
      });
      backend.setSelection(SELECTION);
      await editEdge(backend, true);
      tick(MOCK_COPY_MS + MOCK_MIC_READY_MS);
      expect(backend.peek().dictation.phase.phase).toBe("listening");
      backend.destroy();
    }
  });

  it("regression: one take at a time: the edges of the other key are dropped while a take runs; a CLI edit edge toggles", async () => {
    const backend = new MockBackend({ now: () => clock, history: [] });
    backend.setSelection(SELECTION);
    await backend.invoke("hotkey_edge", { pressed: true, source: "hotkey" });
    tick(MOCK_MIC_READY_MS);
    await editEdge(backend, true);
    await editEdge(backend, false);
    expect(backend.peek().dictation).toMatchObject({
      session: 1,
      kind: "dictation",
      phase: { phase: "listening" },
    });
    await backend.invoke("hotkey_edge", { pressed: false, source: "hotkey" });
    expect(backend.peek().dictation.phase.phase).toBe("processing");
    await editEdge(backend, true);
    expect(backend.peek().dictation).toMatchObject({ session: 1, kind: "dictation" });
    tick(MOCK_ASR_MS + MOCK_REFINE_MS);
    expect(backend.peek().dictation.phase.phase).toBe("done");
    // The CLI (`voltip --edit-toggle`): a press starts, the next press stops.
    await editEdge(backend, true, "cli");
    expect(backend.peek().dictation).toMatchObject({ session: 2, kind: "edit" });
    tick(MOCK_COPY_MS + MOCK_MIC_READY_MS);
    await backend.invoke("hotkey_edge", { pressed: true, source: "hotkey", purpose: "home" });
    expect(backend.peek().dictation).toMatchObject({ session: 2, phase: { phase: "listening" } });
    await editEdge(backend, true, "cli");
    expect(backend.peek().dictation.phase).toMatchObject({ phase: "processing" });
    tick(MOCK_ASR_MS + MOCK_REFINE_MS + MOCK_FINALIZE_MS);
    expect(backend.peek().dictation.phase).toMatchObject({ phase: "done", text: MOCK_EDIT_TEXT });
    backend.destroy();
  });

  it("regression: settings_set_edit_hotkey validates like the core: never the dictation chord and null switches off and the hotkey status follows both chords", async () => {
    const backend = new MockBackend({ now: () => clock, history: [] });
    const events = collect(backend);
    expect(backend.peek().settings.edit_hotkey).toBe("Ctrl+Alt+E");
    expect(backend.peek().hotkey.edit_registered).toBe("Ctrl+Alt+E");
    await backend.invoke("settings_set_edit_hotkey", { hotkey: "Ctrl+Alt+Shift+E" });
    expect(backend.peek().settings.edit_hotkey).toBe("Ctrl+Alt+Shift+E");
    expect(backend.peek().hotkey).toMatchObject({
      registered: "Ctrl+Alt+Space",
      edit_registered: "Ctrl+Alt+Shift+E",
    });
    const errors = () => events.flatMap((e) => (e.type === "error" ? [e.message] : []));
    await backend.invoke("settings_set_edit_hotkey", { hotkey: "E" });
    await backend.invoke("settings_set_edit_hotkey", { hotkey: "alt+ctrl+space" });
    await backend.invoke("settings_set_hotkey", { hotkey: "shift+ctrl+alt+e" });
    expect(errors()).toEqual([
      expect.stringContaining("修饰键"),
      "edit_hotkey: alt+ctrl+space 已用作听写快捷键",
      "hotkey: shift+ctrl+alt+e 已用作「语音编辑」的快捷键",
    ]);
    expect(backend.peek().settings).toMatchObject({
      hotkey: "Ctrl+Alt+Space",
      edit_hotkey: "Ctrl+Alt+Shift+E",
    });
    // The recorder suspends both registrations and closing it restores both.
    await backend.invoke("hotkey_capture", { active: true });
    expect(backend.peek().hotkey.registered).toBeUndefined();
    expect(backend.peek().hotkey.edit_registered).toBeUndefined();
    await backend.invoke("hotkey_capture", { active: false });
    expect(backend.peek().hotkey.edit_registered).toBe("Ctrl+Alt+Shift+E");
    await backend.invoke("settings_set_edit_hotkey", { hotkey: null });
    expect(backend.peek().settings.edit_hotkey).toBeNull();
    expect(backend.peek().hotkey.edit_registered).toBeUndefined();
    expect(backend.peek().hotkey.registered).toBe("Ctrl+Alt+Space");
    // Off: the dictation key may take any chord again.
    await backend.invoke("settings_set_hotkey", { hotkey: "Ctrl+Alt+E" });
    expect(backend.peek().settings.hotkey).toBe("Ctrl+Alt+E");
    const seeded = new MockBackend({ settings: { ...defaultSettings(), edit_hotkey: null } });
    expect(seeded.peek().hotkey.edit_registered).toBeUndefined();
    expect(mockSameChord("Ctrl+Alt+E", "alt + control + e")).toBe(true);
    expect(mockSameChord("Ctrl+Alt+E", "Ctrl+Alt+Shift+E")).toBe(false);
    expect(mockSameChord("Cmd+E", "Meta+e")).toBe(true);
    seeded.destroy();
    backend.destroy();
  });

  it("docs/dictation.md §28: settings_set_copy_last_hotkey is one of three distinct chords, none by default", async () => {
    const backend = new MockBackend({ now: () => clock, history: [] });
    const events = collect(backend);
    const errors = () => events.flatMap((e) => (e.type === "error" ? [e.message] : []));
    expect(backend.peek().settings.copy_last_hotkey).toBeUndefined();
    expect(backend.peek().hotkey.copy_last_registered).toBeUndefined();
    await backend.invoke("settings_set_copy_last_hotkey", { hotkey: "Ctrl+Shift+V" });
    expect(backend.peek().settings.copy_last_hotkey).toBe("Ctrl+Shift+V");
    expect(backend.peek().hotkey.copy_last_registered).toBe("Ctrl+Shift+V");
    await backend.invoke("settings_set_copy_last_hotkey", { hotkey: "V" });
    await backend.invoke("settings_set_copy_last_hotkey", { hotkey: "alt+ctrl+space" });
    await backend.invoke("settings_set_copy_last_hotkey", { hotkey: "ctrl+alt+e" });
    await backend.invoke("settings_set_hotkey", { hotkey: "shift+ctrl+v" });
    await backend.invoke("settings_set_edit_hotkey", { hotkey: "ctrl+shift+v" });
    expect(errors()).toEqual([
      expect.stringContaining("修饰键"),
      "copy_last_hotkey: alt+ctrl+space 已用作听写快捷键",
      "copy_last_hotkey: ctrl+alt+e 已用作「语音编辑」的快捷键",
      "hotkey: shift+ctrl+v 已用作「复制上一条结果」的快捷键",
      "edit_hotkey: ctrl+shift+v 已用作「复制上一条结果」的快捷键",
    ]);
    await backend.invoke("hotkey_capture", { active: true });
    expect(backend.peek().hotkey.copy_last_registered).toBeUndefined();
    await backend.invoke("hotkey_capture", { active: false });
    expect(backend.peek().hotkey.copy_last_registered).toBe("Ctrl+Shift+V");
    await backend.invoke("settings_set_copy_last_hotkey", { hotkey: null });
    expect(backend.peek().settings).not.toHaveProperty("copy_last_hotkey");
    expect(backend.peek().hotkey.copy_last_registered).toBeUndefined();
    const seeded = new MockBackend({ settings: { copy_last_hotkey: "Ctrl+Shift+V" } });
    expect(seeded.peek().hotkey.copy_last_registered).toBe("Ctrl+Shift+V");
    seeded.destroy();
    backend.destroy();
  });
});

describe("MockBackend home take (docs/dictation.md section 36)", () => {
  const T0 = 1_758_700_000_000;
  let clock = T0;
  beforeEach(() => {
    clock = T0;
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const tick = (ms: number) => {
    clock += ms;
    vi.advanceTimersByTime(ms);
  };
  const URL = "http://192.168.1.20:8123";
  const homeEdge = (backend: MockBackend, pressed: boolean, source: "hotkey" | "cli" = "hotkey") =>
    backend.invoke("hotkey_edge", { pressed, source, purpose: "home" });
  const phases = (events: UiEvent[]) =>
    events.flatMap((e) =>
      e.type === "dictation"
        ? [`${e.kind}:${e.phase.phase}${e.phase.phase === "processing" ? `/${e.phase.stage}` : ""}`]
        : [],
    );
  const setUp = (options: MockBackendOptions = {}) =>
    new MockBackend({
      now: () => clock,
      history: [],
      ...options,
      settings: { home: { url: URL }, ...options.settings },
      home: { tokenSaved: true, ...options.home },
    });
  const errors = (events: UiEvent[]) =>
    events.flatMap((e) => (e.type === "error" ? [e.message] : []));

  it("regression: the home key hands the command, the dictionary's corrections applied, to Home Assistant and shows its answer; nothing is polished, ruled, typed, kept or recorded", async () => {
    const backend = setUp({ home: { heard: "打开客厅等" } });
    const events = collect(backend);
    await backend.invoke("dictionary_add", {
      entry: { term: "客厅灯", heard_as: ["客厅等"], enabled: true },
    });
    // A rule that would change the command, and a streaming output mode: neither applies.
    await backend.invoke("rules_add", {
      rule: {
        name: "灯",
        kind: "literal",
        pattern: "灯",
        replacement: "灯光",
        case_sensitive: true,
        enabled: true,
      },
    });
    await backend.invoke("settings_set_engines", {
      engines: { ...defaultEngineSettings(), output_mode: "streaming_final" },
    });
    await homeEdge(backend, true);
    expect(backend.peek().dictation).toMatchObject({
      session: 1,
      kind: "home",
      source: "microphone",
      phase: { phase: "listening", ready: false },
    });
    expect(backend.peek().dictation.context).toBeUndefined();
    tick(MOCK_MIC_READY_MS);
    tick(1000);
    await homeEdge(backend, false);
    tick(MOCK_ASR_MS);
    expect(backend.peek().dictation.phase).toMatchObject({
      phase: "processing",
      stage: "commanding",
    });
    tick(MOCK_HOME_MS);
    const phase = backend.peek().dictation.phase;
    expect(phase).toMatchObject({
      phase: "answered",
      text: "打开客厅灯",
      raw_text: "打开客厅等",
      asr_ms: MOCK_ASR_MS,
      answer: MOCK_HOME_ANSWER,
    });
    expect(phase.phase === "answered" && phase.timing?.home_ms).toBe(MOCK_HOME_MS);
    expect(phases(events)).toEqual([
      "home:listening",
      "home:listening",
      "home:processing/transcribing",
      "home:processing/commanding",
      "home:answered",
    ]);
    expect(backend.homeCommands).toEqual(["打开客厅灯"]);
    // No history entry, no kept recording, nothing pasted.
    expect([backend.peek().history_total, backend.peek().audio_cache.recordings]).toEqual([0, []]);
    expect(backend.pastes).toEqual([]);
    // An answer Home Assistant carried out dwells like a text, then the pill goes.
    tick(MOCK_DICTATION_FAILED_DWELL_MS);
    expect(backend.peek().dictation.phase.phase).toBe("idle");
    expect(MOCK_HOME_RAW.length).toBeGreaterThan(0);
    backend.destroy();
  });

  it("with no Home Assistant set up the press is refused at once and no microphone opens", async () => {
    for (const options of [
      { settings: { home: {} } },
      { home: { tokenSaved: false } },
      { role: "phone" as const },
    ] satisfies MockBackendOptions[]) {
      const backend = setUp(options);
      const events = collect(backend);
      await homeEdge(backend, true, "cli");
      expect(phases(events)).toEqual(["home:failed"]);
      expect(backend.peek().dictation.phase).toEqual({
        phase: "failed",
        code: "home_unavailable",
        message: "home: 没有设置 Home Assistant",
      });
      tick(MOCK_DICTATION_DWELL_MS);
      expect(backend.peek().dictation.phase.phase).toBe("idle");
      expect(backend.homeCommands).toEqual([]);
      backend.destroy();
    }
  });

  it("a cancel before the command goes out cancels the take; once Home Assistant has it the answer still shows", async () => {
    const backend = setUp();
    await homeEdge(backend, true, "cli");
    tick(MOCK_MIC_READY_MS);
    await homeEdge(backend, true, "cli");
    expect(backend.peek().dictation.phase).toMatchObject({ stage: "transcribing" });
    await backend.invoke("dictation_cancel");
    expect(backend.peek().dictation.phase.phase).toBe("cancelled");
    tick(MOCK_ASR_MS + MOCK_HOME_MS);
    expect(backend.homeCommands).toEqual([]);
    tick(MOCK_DICTATION_DWELL_MS);
    await homeEdge(backend, true, "cli");
    tick(MOCK_MIC_READY_MS);
    await homeEdge(backend, true, "cli");
    tick(MOCK_ASR_MS);
    expect(backend.peek().dictation.phase).toMatchObject({ stage: "commanding" });
    await backend.invoke("dictation_cancel");
    expect(backend.peek().dictation.phase).toMatchObject({ stage: "commanding" });
    tick(MOCK_HOME_MS);
    expect(backend.peek().dictation.phase.phase).toBe("answered");
    expect(backend.homeCommands).toEqual([MOCK_HOME_RAW]);
    backend.destroy();
  });

  it("an answer Home Assistant did not carry out and a request that failed are cards that stay while 识别结果卡片常驻 is on; a command corrected away is no speech", async () => {
    const refused = {
      kind: { type: "error" as const, code: "no_valid_targets" },
      speech: "抱歉，没有找到叫书房灯的设备",
      success: [],
      failed: [],
      continue_conversation: false,
    };
    const backend = setUp({
      settings: {
        home: { url: URL },
        engines: { ...defaultEngineSettings(), result_cards_stay: true },
      },
      home: { answer: refused },
    });
    const take = async () => {
      await homeEdge(backend, true, "cli");
      tick(MOCK_MIC_READY_MS);
      await homeEdge(backend, true, "cli");
      tick(MOCK_ASR_MS + MOCK_HOME_MS);
    };
    await take();
    expect(backend.peek().dictation.phase).toMatchObject({ phase: "answered", answer: refused });
    tick(MOCK_DICTATION_FAILED_DWELL_MS * 10);
    expect(backend.peek().dictation.phase.phase).toBe("answered");
    await backend.invoke("dictation_dismiss", { session: backend.peek().dictation.session });
    expect(backend.peek().dictation.phase.phase).toBe("idle");
    backend.setHome({ answer: { failure: "unreachable", detail: "connection refused" } });
    await take();
    expect(backend.peek().dictation.phase).toEqual({
      phase: "failed",
      code: "home",
      message: "home: 连不上 Home Assistant：connection refused",
    });
    tick(MOCK_DICTATION_FAILED_DWELL_MS * 10);
    expect(backend.peek().dictation.phase.phase).toBe("failed");
    backend.setHome({ answer: { failure: "timeout" } });
    await take();
    expect(backend.peek().dictation.phase).toMatchObject({
      message: "home: Home Assistant 没有及时回应",
    });
    // An answer it carried out dwells and goes, card setting or not.
    backend.setHome({ answer: MOCK_HOME_ANSWER });
    await take();
    tick(MOCK_DICTATION_FAILED_DWELL_MS);
    expect(backend.peek().dictation.phase.phase).toBe("idle");
    // Nothing heard leaves nothing to send.
    backend.setHome({ heard: "   " });
    await take();
    expect(backend.peek().dictation.phase).toMatchObject({ phase: "failed", code: "no_speech" });
    expect(backend.homeCommands).toHaveLength(4);
    backend.destroy();
  });

  it("regression: settings_set_home checks like the core: plain http off the local network, a bad pipeline and a bad token are refused and save nothing; the token is kept, replaced or removed; the names sync again", async () => {
    const backend = new MockBackend({ now: () => clock, history: [] });
    const events = collect(backend);
    expect([backend.peek().settings.home, backend.peek().home]).toEqual([
      {},
      { token_saved: false, names_count: 0 },
    ]);
    const set = (url: string | null, pipeline: string | null, token: string | null) =>
      backend.invoke("settings_set_home", { url, pipeline, token });
    await set("http://ha.example.com:8123", null, "t");
    await set("ws://192.168.1.20:8123", null, null);
    await set(URL, "Home Assistant", null);
    await set(URL, null, "not a token");
    expect(errors(events)).toEqual([
      "home.url: 只有局域网 IP 地址和 localhost 可以使用 http，其他地址请使用 https",
      "home.url: 只支持 http 和 https 地址",
      "home.pipeline: 管线 ID 无效：最多 64 个字符，不含空格",
      "home.token: 令牌无效：请粘贴 Home Assistant 中创建的长期访问令牌",
    ]);
    expect([backend.peek().settings.home, backend.savedHomeToken()]).toEqual([{}, undefined]);
    // Saved tidy; the token goes to the keychain, never into the state; the names follow.
    await set(" http://192.168.1.20:8123/ ", " 01hx ", " eyJ.token\n");
    expect(backend.peek().settings.home).toEqual({ url: URL, pipeline: "01hx" });
    expect(backend.savedHomeToken()).toBe("eyJ.token");
    expect(backend.peek().home).toEqual({ token_saved: true, names_count: 0 });
    expect(JSON.stringify(backend.peek())).not.toContain("eyJ.token");
    tick(MOCK_HOME_NAMES_MS);
    expect(backend.peek().home).toEqual({
      token_saved: true,
      names_count: MOCK_HOME_NAMES,
      synced_at_ms: clock,
    });
    // `null` keeps the token, and the same address keeps the names until the next sync.
    await set(URL, null, null);
    expect([backend.savedHomeToken(), backend.peek().home.names_count]).toEqual([
      "eyJ.token",
      MOCK_HOME_NAMES,
    ]);
    tick(MOCK_HOME_NAMES_MS);
    // Another address drops the names of the one before; a blank token removes the token.
    await set("https://ha.example.com", null, "");
    expect(backend.savedHomeToken()).toBeUndefined();
    expect(backend.peek().home).toEqual({ token_saved: false, names_count: 0 });
    tick(MOCK_HOME_NAMES_MS);
    expect(backend.peek().home.names_count).toBe(0);
    await set(null, null, null);
    expect(backend.peek().settings.home).toEqual({});
    const phone = new MockBackend({ role: "phone" });
    const phoneEvents = collect(phone);
    await phone.invoke("settings_set_home", { url: URL, pipeline: null, token: "t" });
    expect(errors(phoneEvents)).toEqual(["home: 此设备不能连接 Home Assistant"]);
    phone.destroy();
    backend.destroy();
  });

  it("home_sync_names is refused while none is set up; a failed sync keeps the names of the last one that worked", async () => {
    const backend = setUp();
    const events = collect(backend);
    expect(backend.peek().home).toEqual({
      token_saved: true,
      names_count: MOCK_HOME_NAMES,
      synced_at_ms: T0,
    });
    backend.setHome({ names: 7 });
    await backend.invoke("home_sync_names");
    await backend.invoke("home_sync_names");
    tick(MOCK_HOME_NAMES_MS);
    expect(backend.peek().home).toMatchObject({ names_count: 7, synced_at_ms: clock });
    expect(events.filter((e) => e.type === "home")).toHaveLength(1);
    backend.setHome({ names: "auth" });
    await backend.invoke("home_sync_names");
    tick(MOCK_HOME_NAMES_MS);
    expect(backend.peek().home).toMatchObject({ names_count: 7, error: "auth" });
    backend.setHome({ names: 9 });
    await backend.invoke("home_sync_names");
    tick(MOCK_HOME_NAMES_MS);
    expect(backend.peek().home.error).toBeUndefined();
    const unset = new MockBackend({ now: () => clock });
    const unsetEvents = collect(unset);
    await unset.invoke("home_sync_names");
    expect(errors(unsetEvents)).toEqual(["home: 没有设置 Home Assistant"]);
    const failing = setUp({ home: { names: "unreachable" } });
    expect(failing.peek().home).toEqual({
      token_saved: true,
      names_count: 0,
      error: "unreachable",
    });
    const phone = new MockBackend({ role: "phone" });
    const phoneEvents = collect(phone);
    await phone.invoke("home_sync_names");
    expect(errors(phoneEvents)).toEqual(["home: 此设备不能连接 Home Assistant"]);
    for (const b of [unset, failing, phone, backend]) b.destroy();
  });

  it("regression: home_probe refuses what the core refuses before any request, with the form's values over the saved ones, and answers after a moment; the token typed is never kept", async () => {
    const backend = new MockBackend({ now: () => clock, history: [] });
    const events = collect(backend);
    const probe = (url: string | null, token: string | null, pipeline: string | null = null) =>
      backend.invoke("home_probe", { url, token, pipeline });
    const answers = () =>
      events.flatMap((e) =>
        e.type === "home_probe" ? [e.result === "ok" ? `ok ${e.version ?? ""}` : e.reason] : [],
      );
    await probe(null, null);
    await probe("192.168.1.20:8123", "t");
    await probe("http://ha.example.com", "t");
    await probe(URL, "t", "two words");
    await probe(URL, "a b");
    await probe(URL, null);
    expect(answers()).toEqual([
      "url_missing",
      "invalid_url",
      "plain_http",
      "invalid_pipeline",
      "invalid_token",
      "token_missing",
    ]);
    expect(backend.homeProbes).toEqual([]);
    await probe(` ${URL}/ `, " typed-token ", " 01hx ");
    tick(MOCK_HOME_PROBE_MS);
    expect(answers().at(-1)).toBe(`ok ${MOCK_HOME_VERSION}`);
    expect(events.at(-1)).toEqual({
      type: "home_probe",
      result: "ok",
      version: MOCK_HOME_VERSION,
      latency_ms: MOCK_HOME_PROBE_MS,
    });
    expect(backend.homeProbes).toEqual([{ url: URL, pipeline: "01hx" }]);
    expect(backend.savedHomeToken()).toBeUndefined();
    // The saved values stand in for blank ones.
    const saved = setUp({ settings: { home: { url: URL, pipeline: "01hx" } } });
    const savedEvents = collect(saved);
    saved.setHome({ probe: { failure: "auth", detail: "auth_invalid" } });
    await saved.invoke("home_probe", { url: null, token: null, pipeline: null });
    tick(MOCK_HOME_PROBE_MS);
    expect(saved.homeProbes).toEqual([{ url: URL, pipeline: "01hx" }]);
    expect(savedEvents.at(-1)).toEqual({
      type: "home_probe",
      result: "failed",
      reason: "auth",
      detail: "auth_invalid",
    });
    saved.setHome({ probe: {} });
    await saved.invoke("home_probe", { url: null, token: null, pipeline: null });
    tick(MOCK_HOME_PROBE_MS);
    expect(savedEvents.at(-1)).toEqual({
      type: "home_probe",
      result: "ok",
      latency_ms: MOCK_HOME_PROBE_MS,
    });
    const phone = new MockBackend({ role: "phone" });
    const phoneEvents = collect(phone);
    await phone.invoke("home_probe", { url: URL, token: "t", pipeline: null });
    expect(phoneEvents.at(-1)).toEqual({
      type: "home_probe",
      result: "failed",
      reason: "unsupported",
    });
    for (const b of [saved, phone, backend]) b.destroy();
  });

  it("the home hotkey is one of five distinct chords, none by default", async () => {
    const backend = new MockBackend({ now: () => clock, history: [] });
    const events = collect(backend);
    expect(backend.peek().settings.home_hotkey).toBeUndefined();
    expect(backend.peek().hotkey.home_registered).toBeUndefined();
    expect(backend.peek().hotkey.capabilities?.home_toggle_command).toBe(
      "voltip-desktop --home-toggle",
    );
    await backend.invoke("settings_set_copy_last_hotkey", { hotkey: "Ctrl+Shift+V" });
    await backend.invoke("settings_set_learn_hotkey", { hotkey: "Ctrl+Alt+L" });
    await backend.invoke("settings_set_home_hotkey", { hotkey: "Ctrl+Alt+H" });
    expect(backend.peek().settings.home_hotkey).toBe("Ctrl+Alt+H");
    expect(backend.peek().hotkey.home_registered).toBe("Ctrl+Alt+H");
    await backend.invoke("settings_set_home_hotkey", { hotkey: "H" });
    await backend.invoke("settings_set_home_hotkey", { hotkey: "alt+ctrl+space" });
    await backend.invoke("settings_set_home_hotkey", { hotkey: "ctrl+alt+e" });
    await backend.invoke("settings_set_home_hotkey", { hotkey: "shift+ctrl+v" });
    await backend.invoke("settings_set_home_hotkey", { hotkey: "ctrl+alt+l" });
    await backend.invoke("settings_set_hotkey", { hotkey: "ctrl+alt+h" });
    await backend.invoke("settings_set_edit_hotkey", { hotkey: "ctrl+alt+h" });
    await backend.invoke("settings_set_copy_last_hotkey", { hotkey: "ctrl+alt+h" });
    await backend.invoke("settings_set_learn_hotkey", { hotkey: "ctrl+alt+h" });
    expect(errors(events)).toEqual([
      expect.stringContaining("修饰键"),
      "home_hotkey: alt+ctrl+space 已用作听写快捷键",
      "home_hotkey: ctrl+alt+e 已用作「语音编辑」的快捷键",
      "home_hotkey: shift+ctrl+v 已用作「复制上一条结果」的快捷键",
      "home_hotkey: ctrl+alt+l 已用作「从选中文字学习」的快捷键",
      "hotkey: ctrl+alt+h 已用作「家居」的快捷键",
      "edit_hotkey: ctrl+alt+h 已用作「家居」的快捷键",
      "copy_last_hotkey: ctrl+alt+h 已用作「家居」的快捷键",
      "learn_hotkey: ctrl+alt+h 已用作「家居」的快捷键",
    ]);
    await backend.invoke("hotkey_capture", { active: true });
    expect(backend.peek().hotkey.home_registered).toBeUndefined();
    await backend.invoke("hotkey_capture", { active: false });
    expect(backend.peek().hotkey.home_registered).toBe("Ctrl+Alt+H");
    await backend.invoke("settings_set_home_hotkey", { hotkey: null });
    expect(backend.peek().settings).not.toHaveProperty("home_hotkey");
    expect(backend.peek().hotkey.home_registered).toBeUndefined();
    const seeded = new MockBackend({ settings: { home_hotkey: "Ctrl+Alt+H" } });
    expect(seeded.peek().hotkey.home_registered).toBe("Ctrl+Alt+H");
    seeded.destroy();
    backend.destroy();
  });

  it("one take at a time: the home key's edges are dropped while a dictation runs, and the dictation key's while a home take runs", async () => {
    const backend = setUp();
    await backend.invoke("hotkey_edge", { pressed: true, source: "hotkey" });
    tick(MOCK_MIC_READY_MS);
    await homeEdge(backend, true);
    await homeEdge(backend, false);
    expect(backend.peek().dictation).toMatchObject({ session: 1, kind: "dictation" });
    await backend.invoke("hotkey_edge", { pressed: false, source: "hotkey" });
    tick(MOCK_ASR_MS + MOCK_REFINE_MS);
    tick(MOCK_DICTATION_FAILED_DWELL_MS);
    await homeEdge(backend, true);
    tick(MOCK_MIC_READY_MS);
    await backend.invoke("hotkey_edge", { pressed: true, source: "hotkey" });
    expect(backend.peek().dictation).toMatchObject({ session: 2, kind: "home" });
    await homeEdge(backend, false);
    expect(backend.peek().dictation.phase).toMatchObject({ phase: "processing" });
    backend.destroy();
  });
});

describe("MockBackend 从选中文字学习 (docs/dictation.md section 35)", () => {
  const T = 1_758_700_000_000;
  const take: HistoryEntry = {
    id: "00000000-0000-4000-8000-000000000035",
    at_ms: T,
    raw_text: "我在用 Quinn for max 做测试",
    text: "我在用 Quinn for max 做测试",
    refined: false,
    asr_model: "m",
    duration_ms: 1000,
    asr_ms: 100,
    outcome: { kind: "inserted", via: "paste" },
    starred: false,
    mode: "whole_take",
    kind: "dictation",
    corrected: { text: "我在用 Qwen 4 max 做测试", at_ms: T + 1, via: "selection" },
  };
  const notice = (safe: boolean): LearnNotice => ({
    id: 7,
    outcome: {
      kind: "learned",
      pairs: [{ heard: "Quinn for", polished: "Qwen 4", history_id: take.id }],
      safe,
    },
    shown: true,
  });

  it("the learn hotkey is one of four distinct chords, none by default", async () => {
    const backend = new MockBackend({ now: () => T, history: [] });
    const events = collect(backend);
    const errors = () => events.flatMap((e) => (e.type === "error" ? [e.message] : []));
    expect(backend.peek().settings.learn_hotkey).toBeUndefined();
    await backend.invoke("settings_set_copy_last_hotkey", { hotkey: "Ctrl+Shift+V" });
    await backend.invoke("settings_set_learn_hotkey", { hotkey: "Ctrl+Alt+L" });
    expect(backend.peek().settings.learn_hotkey).toBe("Ctrl+Alt+L");
    expect(backend.peek().hotkey.learn_registered).toBe("Ctrl+Alt+L");
    await backend.invoke("settings_set_learn_hotkey", { hotkey: "alt+ctrl+space" });
    await backend.invoke("settings_set_learn_hotkey", { hotkey: "ctrl+alt+e" });
    await backend.invoke("settings_set_learn_hotkey", { hotkey: "shift+ctrl+v" });
    await backend.invoke("settings_set_hotkey", { hotkey: "ctrl+alt+l" });
    await backend.invoke("settings_set_edit_hotkey", { hotkey: "ctrl+alt+l" });
    await backend.invoke("settings_set_copy_last_hotkey", { hotkey: "ctrl+alt+l" });
    expect(errors()).toEqual([
      "learn_hotkey: alt+ctrl+space 已用作听写快捷键",
      "learn_hotkey: ctrl+alt+e 已用作「语音编辑」的快捷键",
      "learn_hotkey: shift+ctrl+v 已用作「复制上一条结果」的快捷键",
      "hotkey: ctrl+alt+l 已用作「从选中文字学习」的快捷键",
      "edit_hotkey: ctrl+alt+l 已用作「从选中文字学习」的快捷键",
      "copy_last_hotkey: ctrl+alt+l 已用作「从选中文字学习」的快捷键",
    ]);
    await backend.invoke("settings_set_learn_hotkey", { hotkey: null });
    expect(backend.peek().settings).not.toHaveProperty("learn_hotkey");
    expect(backend.peek().hotkey.learn_registered).toBeUndefined();
    backend.destroy();
  });

  it("the notice's 加入词典, 撤销 and × go through the batch of the learning suggestions", async () => {
    const backend = new MockBackend({ now: () => T, history: [take] });
    backend.showLearnNotice(notice(true));
    await backend.invoke("learn_notice_accept", { id: 6 });
    expect(backend.peek().learn_notice?.accepted).toBeUndefined();
    await backend.invoke("learn_notice_accept", { id: 7 });
    await vi.waitFor(() => {
      expect(backend.peek().learn_notice?.accepted).toMatchObject({ added: 1, refused: 0 });
    });
    expect(backend.peek().dictionary).toMatchObject([{ term: "Qwen 4", heard_as: ["Quinn for"] }]);
    await backend.invoke("learn_notice_undo", { id: 7 });
    await vi.waitFor(() => {
      expect(backend.peek().learn_notice?.undone).toEqual({ kind: "undone" });
    });
    expect(backend.peek().dictionary).toEqual([]);
    await backend.invoke("learn_notice_dismiss", { id: 7 });
    expect(backend.peek().learn_notice).toBeNull();
    // A short spelling is not added from the pill.
    backend.showLearnNotice(notice(false));
    await backend.invoke("learn_notice_accept", { id: 7 });
    expect(backend.peek().learn_notice?.accepted).toBeUndefined();
    await backend.openSuggestions();
    expect(backend.suggestionsOpens).toBe(1);
    backend.destroy();
  });

  it("移除 forgets the correction and its suggestion, the inserted text stays", async () => {
    const backend = new MockBackend({ now: () => T, history: [take] });
    const pairs = async () => {
      const answer = await backend.vocabularySuggestions();
      return answer.status === "ready" ? answer.pairs.map((p) => [p.heard, p.from_edits]) : [];
    };
    expect(await pairs()).toEqual([["Quinn for", 1]]);
    await backend.invoke("history_clear_corrected", { id: take.id });
    expect(backend.peek().history_recent[0]?.corrected).toBeUndefined();
    expect(backend.peek().history_recent[0]?.text).toBe(take.text);
    expect(await pairs()).toEqual([]);
    backend.destroy();
  });
});

describe("MockBackend LAN pairing, always-on pairing and the phone's commands", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** The desktops a phone has paired, the second one online. */
  function onlineDesktop(now: number) {
    const desktop = sampleDevices(now)[1];
    if (!desktop) throw new Error("fixture");
    return { ...desktop, connection: { state: "online" as const } };
  }

  it("counts the relay checks the app asks for (docs/pairing.md 「重连」), and the LAN commands are gone", async () => {
    const phone = new MockBackend({ role: "phone" });
    await phone.invoke("relay_reconnect");
    await phone.invoke("relay_reconnect");
    expect(phone.relayChecks).toBe(2);
    const unknown = "pairing_join_nearby" as Parameters<MockBackend["invoke"]>[0];
    await expect(
      phone.invoke(unknown, { fingerprint: "0000000000000000" } as never),
    ).rejects.toThrow("is not a function");
    phone.destroy();
  });

  it("regression: always-on pairing renews before the code lapses, opens the next window after a pairing or a cancel, and closes the waiting one when off; the phone refuses it", async () => {
    const phone = new MockBackend({ role: "phone" });
    const phoneEvents = collect(phone);
    await phone.invoke("settings_set_pairing_always_on", { enabled: true });
    expect(phoneEvents.at(-1)).toEqual({ type: "error", message: ALWAYS_ON_DESKTOP_ONLY });
    expect(phone.peek().settings.pairing_always_on).toBe(false);
    phone.destroy();

    const desktop = new MockBackend({ ttlSecs: 12 });
    await desktop.invoke("settings_set_pairing_always_on", { enabled: true });
    expect(desktop.peek().settings.pairing_always_on).toBe(true);
    vi.advanceTimersByTime(300);
    expect(desktop.peek().pairing.state).toEqual({ state: "waiting_for_peer" });
    const first = desktop.peek().pairing.session_id;
    // Switching it on again while a window is open changes nothing.
    await desktop.invoke("settings_set_pairing_always_on", { enabled: true });
    expect(desktop.peek().pairing.session_id).toBe(first);
    // 12 s code, renewed with 10 s left: a new session, never the expired screen.
    vi.advanceTimersByTime(2000);
    vi.advanceTimersByTime(300);
    expect(desktop.peek().pairing.state).toEqual({ state: "waiting_for_peer" });
    expect(desktop.peek().pairing.session_id).not.toBe(first);
    // A pairing, then the next window after the pause.
    desktop.simulatePeerJoined();
    vi.advanceTimersByTime(400);
    await desktop.invoke("pairing_confirm");
    desktop.simulatePeerConfirmed();
    expect(desktop.peek().pairing.state).toEqual({ state: "trusted" });
    vi.advanceTimersByTime(MOCK_ALWAYS_ON_PAUSE_MS + 300);
    expect(desktop.peek().pairing.state).toEqual({ state: "waiting_for_peer" });
    // A cancel is followed by the next window too, and 完成 (reset) opens one straight away.
    await desktop.invoke("pairing_cancel");
    expect(desktop.peek().pairing.state.state).toBe("failed");
    vi.advanceTimersByTime(MOCK_ALWAYS_ON_PAUSE_MS + 300);
    expect(desktop.peek().pairing.state).toEqual({ state: "waiting_for_peer" });
    await desktop.invoke("pairing_reset");
    expect(desktop.peek().pairing.state).toEqual({ state: "idle" });
    vi.advanceTimersByTime(300);
    expect(desktop.peek().pairing.state).toEqual({ state: "waiting_for_peer" });
    // Off: the waiting window closes, and nothing opens after.
    await desktop.invoke("settings_set_pairing_always_on", { enabled: false });
    expect(desktop.peek().pairing.state).toEqual({ state: "idle" });
    vi.advanceTimersByTime(MOCK_ALWAYS_ON_PAUSE_MS + 20_000);
    expect(desktop.peek().pairing.state).toEqual({ state: "idle" });
    // Off during a pairing under way: it runs to its end.
    await desktop.invoke("pairing_start");
    vi.advanceTimersByTime(300);
    desktop.simulatePeerJoined();
    await desktop.invoke("settings_set_pairing_always_on", { enabled: false });
    expect(desktop.peek().pairing.state.state).not.toBe("idle");
    desktop.destroy();
  });

  it("regression: the phone's texts are refused on the desktop, when empty, too long or to an offline computer; ids keep counting after 清空", async () => {
    const desktop = new MockBackend();
    const desktopEvents = collect(desktop);
    await desktop.invoke("phone_text_send", {
      publicKey: MOCK_PUBLIC_KEYS.desktop,
      body: "x",
      source: "typed",
    });
    expect(desktopEvents.at(-1)).toEqual({ type: "error", message: PHONE_TEXT_UNAVAILABLE });
    desktop.destroy();

    const now = Date.now();
    const target = onlineDesktop(now);
    const offline = { ...target, connection: { state: "offline" as const } };
    const phone = new MockBackend({ role: "phone", devices: [target] });
    const events = collect(phone);
    const send = (body: string, publicKey = target.device.public_key) =>
      phone.invoke("phone_text_send", { publicKey, body, source: "typed" });
    await send("   ");
    expect(events.at(-1)).toEqual({ type: "error", message: "phone text: 没有要发送的文字" });
    await send("字".repeat(MAX_PHONE_TEXT_CHARS + 1));
    expect(events.at(-1)).toMatchObject({ type: "error" });
    await send("x", MOCK_PUBLIC_KEYS.phone);
    expect(events.at(-1)).toEqual({ type: "error", message: "设备不在线" });
    await send("第一条");
    vi.advanceTimersByTime(MOCK_TEXT_MS);
    expect(phone.peek().sent_texts[0]).toMatchObject({
      id: 1,
      state: { state: "delivered", pasted: true },
    });
    await phone.invoke("sent_texts_clear");
    expect(phone.peek().sent_texts).toEqual([]);
    await send("清空后");
    expect(phone.peek().sent_texts[0]?.id).toBe(2);
    phone.publish({ type: "devices", devices: [offline] });
    await send("离线");
    expect(events.at(-1)).toEqual({ type: "error", message: "设备不在线" });
    phone.destroy();
  });

  it("a phone take needs an online computer and one at a time; stop and cancel without one are errors; a second connection check waits for the first", async () => {
    const now = Date.now();
    const target = onlineDesktop(now);
    const phone = new MockBackend({ role: "phone", devices: [target] });
    const events = collect(phone);
    await phone.invoke("phone_take_stop");
    expect(events.at(-1)).toEqual({ type: "error", message: "phone take: 没有进行中的录音" });
    await phone.invoke("phone_take_cancel");
    expect(events.at(-1)).toEqual({ type: "error", message: "phone take: 没有进行中的录音" });
    await phone.invoke("phone_take_start", { publicKey: MOCK_PUBLIC_KEYS.phone });
    expect(events.at(-1)).toEqual({ type: "error", message: "设备不在线" });
    await phone.invoke("phone_take_start", { publicKey: target.device.public_key });
    await phone.invoke("phone_take_start", { publicKey: target.device.public_key });
    expect(events.at(-1)).toEqual({ type: "error", message: "phone take: 已有一次录音在进行" });
    vi.advanceTimersByTime(MOCK_MIC_READY_MS);
    expect(phone.peek().phone_take?.state.state).toBe("listening");
    await phone.invoke("connectivity_check");
    await phone.invoke("connectivity_check");
    expect(events.at(-1)).toEqual({ type: "error", message: "connectivity: 自检正在进行" });
    phone.destroy();
  });
});

describe("MockBackend history queries (docs/dictation.md section 4.4)", () => {
  const T = 1_758_700_000_000;
  const row = (i: number): HistoryEntry => ({
    id: `id-${i}`,
    at_ms: T - i * 60_000,
    raw_text: `第${i}句`,
    text: `第${i}句。`,
    refined: true,
    asr_model: "m",
    duration_ms: 1000,
    asr_ms: 100,
    refine_ms: 50,
    outcome: { kind: "inserted", via: "paste" },
    starred: false,
    mode: "whole_take",
    kind: "dictation",
  });

  it("keeps the whole history for the queries and tells the UI the newest entries and the total", async () => {
    const rows = Array.from({ length: 30 }, (_, i) => row(i));
    const backend = new MockBackend({ now: () => T, history: rows });
    expect(backend.peek().history_recent).toEqual(rows.slice(0, HISTORY_RECENT));
    expect(backend.peek().history_total).toBe(30);
    const tail = await backend.historyQuery({ offset: 25, limit: 10 });
    expect(tail.entries.map((e) => e.id)).toEqual(["id-25", "id-26", "id-27", "id-28", "id-29"]);
    expect([tail.matching, tail.total]).toEqual([30, 30]);
    expect(await backend.historyEntry("id-29")).toEqual(rows[29]);
    expect(await backend.historyEntry("gone")).toBeNull();
    expect((await backend.historyQuery({ query: "第29句", limit: 5 })).entries).toEqual([rows[29]]);
    await backend.invoke("history_star", { id: "id-29", starred: true });
    expect((await backend.historyQuery({ starred: true, limit: 5 })).entries[0]?.id).toBe("id-29");
    await backend.invoke("history_delete", { id: "id-0" });
    expect(backend.log.at(-1)).toMatchObject({ type: "history", total: 29 });
    expect(backend.peek().history_recent[0]?.id).toBe("id-1");
    const stats = await backend.historyStats([T - 3 * 60_000, T + 1]);
    // id-1 to id-3: id-0 was deleted.
    expect(stats.buckets[0]?.count).toBe(3);
    expect(stats.total.count).toBe(29);
    await expect(backend.historyQuery({ limit: 0 })).rejects.toThrow(/limit/);
    await expect(backend.historyStats([5])).rejects.toThrow(/boundaries/);
    await backend.invoke("history_clear");
    expect(backend.peek().history_total).toBe(0);
    expect((await backend.historyHits()).dictionary).toEqual({});
    backend.destroy();
  });

  // Changed by the user's request of 2026-09-30 (item 10, docs/dictation.md §20.7): the phone
  // recognises takes itself when no paired computer is online and keeps them in its own history,
  // so the queries read it as the desktop's do (they answered empty before).
  it("the phone's history holds the takes it recognised itself", async () => {
    const phone = new MockBackend({ role: "phone", history: [row(0)] });
    expect((await phone.historyQuery({ limit: 10 })).entries.map((e) => e.id)).toEqual(["id-0"]);
    expect((await phone.historyEntry("id-0"))?.id).toBe("id-0");
    expect((await phone.historyStats([0, 1, 2])).buckets).toHaveLength(2);
    expect(await phone.historyHits()).toEqual({ dictionary: {}, rules: {} });
    await expect(phone.historyQuery({ limit: 0 })).rejects.toThrow(/limit/);
    phone.destroy();
  });

  it("vocabularyBacktest (section 16.9) tries a draft on the newest recognised takes with the core's semantics", async () => {
    const take = (
      i: number,
      raw: string,
      text: string,
      extra: Partial<HistoryEntry> = {},
    ): HistoryEntry => ({
      ...row(i),
      id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
      raw_text: raw,
      text,
      ...extra,
    });
    const rows = [
      take(0, "用维他命测了一下", "用 Voltip 测了一下。"),
      take(1, "维他命的安装包", "维他命的安装包。"),
      // Not recognised takes: a voice edit and a text the phone sent.
      take(2, "维他命", "x", { kind: "edit", edit: { instruction: "维他命", selection: "y" } }),
      take(3, "手机打的维他命", "手机打的维他命", { origin: { device: "Pixel 8", kind: "typed" } }),
      take(4, "手机录的维他命", "手机录的 Voltip", { origin: { device: "Pixel 8", kind: "take" } }),
    ];
    const backend = new MockBackend({ now: () => T, history: rows });
    const draft: BacktestDraft = {
      kind: "dictionary",
      entry: { term: "Voltip", heard_as: ["维他命"], enabled: true },
    };
    const all = await backend.vocabularyBacktest({ draft });
    expect([all.scanned, all.matched, all.kept]).toEqual([3, 3, 1]);
    expect(all.examples[0]).toMatchObject({ history_id: rows[1]?.id, kept: true });
    const others = await backend.vocabularyBacktest({ draft, historyId: rows[0]?.id, limit: 500 });
    expect([others.scanned, others.matched]).toEqual([2, 2]);
    expect((await backend.vocabularyBacktest({ draft, limit: 1 })).scanned).toBe(1);
    for (const limit of [0, MAX_BACKTEST_LIMIT + 1, 1.5]) {
      await expect(backend.vocabularyBacktest({ draft, limit })).rejects.toThrow(
        "vocabulary_backtest: limit 1–2000",
      );
    }
    await expect(backend.vocabularyBacktest({ draft, historyId: "nope" })).rejects.toThrow(/UUID/);
    const rule: BacktestDraft = {
      kind: "rule",
      rule: {
        name: "维他命 → Voltip",
        kind: "literal",
        pattern: "维他命",
        replacement: "Voltip",
        case_sensitive: false,
        enabled: true,
      },
    };
    expect((await backend.vocabularyBacktest({ draft: rule })).matched).toBe(1);
    await expect(
      backend.vocabularyBacktest({ draft: { ...draft, entry: { ...draft.entry, term: " " } } }),
    ).rejects.toThrow("dictionary: 正确写法不能为空");
    // The phone tries a draft on the takes it recognised itself.
    const phone = new MockBackend({ role: "phone", history: [rows[0] ?? row(0)] });
    expect((await phone.vocabularyBacktest({ draft })).matched).toBe(1);
    phone.destroy();
    backend.destroy();
  });

  it("docs/dictation.md §28: the result card's 复制, 粘贴 and 打开历史 go to the shell", async () => {
    const backend = new MockBackend({ history: [] });
    await backend.overlayCopy("留下的文字");
    expect(backend.overlayCopies).toEqual(["留下的文字"]);
    expect(await backend.overlayPaste("留下的文字")).toEqual({ kind: "pasted" });
    backend.setPasteOutcome({ kind: "copied", reason: "timeout" });
    expect(await backend.overlayPaste("留下的文字")).toEqual({ kind: "copied", reason: "timeout" });
    expect(await backend.overlayPaste(" ")).toEqual({ kind: "failed", reason: "invalid" });
    expect(backend.overlayPastes).toEqual(["留下的文字", "留下的文字"]);
    await backend.invoke("dictation_start");
    expect(await backend.overlayPaste("留下的文字")).toEqual({ kind: "failed", reason: "busy" });
    await backend.openHistory();
    expect(backend.historyOpens).toBe(1);
    backend.destroy();
    const phone = new MockBackend({ role: "phone" });
    await expect(phone.overlayCopy("x")).rejects.toThrow(/overlay_copy/);
    expect(await phone.overlayPaste("x")).toEqual({ kind: "failed", reason: "unsupported" });
    phone.destroy();
  });

  it("docs/dictation.md §38: the pill's drag goes to the shell, a drop is saved and a placement clears it", async () => {
    const backend = new MockBackend({ history: [] });
    expect(await backend.overlayMovable()).toBe(true);
    await backend.overlayDrag("start", 1, 0);
    await backend.overlayDrag("move", 1, 1);
    await backend.overlayDrag("end", 1, 2);
    expect(backend.overlayDrags).toEqual([
      { phase: "start", id: 1, seq: 0 },
      { phase: "move", id: 1, seq: 1 },
      { phase: "end", id: 1, seq: 2 },
    ]);
    backend.simulatePillDropped({ monitor: "DELL U2720Q", x: 2500, y: 9000 });
    expect(backend.peek().settings.overlay_position).toEqual({
      monitor: "DELL U2720Q",
      x: 2500,
      y: 9000,
    });
    await backend.invoke("settings_set_overlay", { placement: "top" });
    expect(backend.peek().settings.overlay).toBe("top");
    expect(backend.peek().settings.overlay_position).toBeUndefined();
    // Unless the command names the place: the appearance put back as it was.
    await backend.invoke("settings_set_overlay", { placement: "bottom", position: { x: 1, y: 2 } });
    expect(backend.peek().settings).toMatchObject({
      overlay: "bottom",
      overlay_position: { x: 1, y: 2 },
    });
    backend.destroy();
    expect(await new MockBackend({ overlayMovable: false }).overlayMovable()).toBe(false);
    const phone = new MockBackend({ role: "phone" });
    expect(await phone.overlayMovable()).toBe(false);
    await expect(phone.overlayDrag("start", 1, 0)).rejects.toThrow(/overlay_drag/);
    phone.destroy();
  });

  it("docs/dictation.md §39.10: the pill's window takes the height its page asks for, away from the pill", async () => {
    const backend = new MockBackend({ history: [] });
    expect(await backend.overlayResize(212.4)).toEqual({ height: 213, grows: "up" });
    expect(await backend.overlayResize(2000)).toEqual({ height: 460, grows: "up" });
    await backend.invoke("settings_set_overlay", { placement: "top" });
    expect(await backend.overlayResize(0)).toEqual({ height: 64, grows: "down" });
    expect(backend.overlayResizes).toEqual([212.4, 2000, 0]);
    // The parts that take clicks stay what the page said last.
    const areas = [{ x: 136, y: 10, width: 208, height: 44 }];
    await backend.overlayResize(64, areas);
    await backend.overlayResize(280);
    expect(backend.overlayAreas).toEqual(areas);
    backend.destroy();
    const phone = new MockBackend({ role: "phone" });
    await expect(phone.overlayResize(100)).rejects.toThrow(/overlay_resize/);
    phone.destroy();
  });

  it("docs/frontend.md §4: 设置's own window is opened only where a test says the shell has one, and its requests are recorded", async () => {
    const browser = new MockBackend({ history: [] });
    expect(await browser.settingsWindowSupported()).toBe(false);
    expect(await browser.openSettingsWindow("dictation", "设置 - Voltip")).toBe(false);
    expect(browser.settingsWindowOpens).toEqual([]);
    browser.destroy();
    const desktop = new MockBackend({ history: [], settingsWindow: true });
    expect(await desktop.settingsWindowSupported()).toBe(true);
    expect(await desktop.openSettingsWindow("dictation", "设置 - Voltip")).toBe(true);
    expect(await desktop.settingsWindowReady()).toBeNull();
    await desktop.openInMain("/feedback");
    expect(desktop.settingsWindowOpens).toEqual([{ section: "dictation", title: "设置 - Voltip" }]);
    expect(desktop.settingsWindowReadies).toBe(1);
    expect(desktop.mainNavigations).toEqual(["/feedback"]);
    desktop.destroy();
    const phone = new MockBackend({ role: "phone", settingsWindow: true });
    expect(await phone.settingsWindowSupported()).toBe(false);
    phone.destroy();
  });

  // The browser preview has no preloaded WebView, even when testing the ordinary window.
  it("regression: a preloaded settings ticket needs a real pending request", async () => {
    const desktop = new MockBackend({ history: [], settingsWindow: true });
    try {
      await expect(desktop.settingsWindowStart(17)).rejects.toThrow(/settings_window_start/);
      expect(desktop.settingsWindowOpens).toEqual([]);
      expect(desktop.settingsWindowReadies).toBe(0);
    } finally {
      desktop.destroy();
    }
  });

  it("the phone copies instead of pasting and shares through its own sheet (§20.7)", async () => {
    const phone = new MockBackend({ role: "phone" });
    expect(await phone.pasteText("今天下午三点开会。")).toEqual({
      kind: "copied",
      reason: "clipboard_only",
    });
    expect(phone.phoneClipboard).toBe("今天下午三点开会。");
    expect(await phone.pasteText("  ")).toEqual({ kind: "failed", reason: "invalid" });
    await phone.invoke("phone_share_text", { text: "今天下午三点开会。" });
    expect(phone.shared).toEqual(["今天下午三点开会。"]);
    await expect(phone.invoke("phone_share_text", { text: " " })).rejects.toThrow(/share/);
    phone.destroy();
    const desktop = new MockBackend();
    await expect(desktop.invoke("phone_share_text", { text: "x" })).rejects.toThrow(
      SHARE_UNAVAILABLE,
    );
    desktop.destroy();
  });
});

describe("MockBackend learning suggestions (docs/dictation.md section 16.10)", () => {
  const T = 1_758_700_000_000;
  const take = (i: number, raw: string, text: string): HistoryEntry => ({
    id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    at_ms: T - i * 60_000,
    raw_text: raw,
    text,
    refined: true,
    asr_model: "m",
    duration_ms: 1000,
    asr_ms: 100,
    refine_ms: 50,
    outcome: { kind: "inserted", via: "paste" },
    starred: false,
    mode: "whole_take",
    kind: "dictation",
  });
  const rows = [
    take(0, "用维他命测了一下", "用 Voltip 测了一下。"),
    take(1, "发到非书群", "发到飞书群。"),
    take(2, "又是非书", "又是飞书。"),
  ];
  const heard = async (backend: MockBackend) => {
    const answer = await backend.vocabularySuggestions();
    return answer.status === "ready" ? answer.pairs.map((p) => p.heard) : answer.status;
  };

  it("suggests the clean-up's pairs; 加入词典 and 撤销 change the dictionary and the answer", async () => {
    const backend = new MockBackend({ now: () => T, history: rows });
    expect(await heard(backend)).toEqual(["非书", "维他命"]);
    const one = await backend.vocabularySuggestions(1);
    expect(one).toMatchObject({ status: "ready", total: 2, refined: 3 });
    for (const limit of [0, 201, 1.5]) {
      await expect(backend.vocabularySuggestions(limit)).rejects.toThrow(
        "vocabulary_suggestions: limit 1–200",
      );
    }
    const pair = { heard: "维他命", polished: "Voltip", historyId: rows[0]?.id ?? "" };
    const outcome = await backend.vocabularySuggestionAccept(pair);
    if (outcome.kind !== "accepted") throw new Error(JSON.stringify(outcome));
    expect(outcome.undo).toMatchObject({ term: "Voltip", created: true, previous_heard_as: [] });
    expect(backend.peek().dictionary).toMatchObject([
      {
        term: "Voltip",
        heard_as: ["维他命"],
        source: { kind: "history", history_id: pair.historyId },
      },
    ]);
    expect(await heard(backend)).toEqual(["非书"]);
    expect(await backend.vocabularySuggestionAccept(pair)).toMatchObject({
      kind: "refused",
      refusal: { kind: "entry", clash: "heard_taken", term: "Voltip" },
    });
    await expect(backend.vocabularySuggestionAccept({ ...pair, heard: " " })).rejects.toThrow(
      /不能为空/,
    );
    await expect(
      backend.vocabularySuggestionAccept({ ...pair, historyId: "nope" }),
    ).rejects.toThrow(/UUID/);
    expect(await backend.vocabularySuggestionUndo(outcome.undo.id)).toEqual({ kind: "undone" });
    expect(backend.peek().dictionary).toEqual([]);
    expect(await backend.vocabularySuggestionUndo(outcome.undo.id)).toEqual({ kind: "expired" });
    await expect(backend.vocabularySuggestionUndo("nope")).rejects.toThrow(/UUID/);
    // An entry changed after the accept is not taken back.
    const again = await backend.vocabularySuggestionAccept(pair);
    if (again.kind !== "accepted") throw new Error(JSON.stringify(again));
    await backend.invoke("dictionary_update", {
      id: again.undo.entry_id,
      entry: { term: "Voltip", heard_as: ["维他命", "沃提普"], enabled: true },
    });
    expect(await backend.vocabularySuggestionUndo(again.undo.id)).toEqual({ kind: "changed" });
    await backend.invoke("dictionary_remove", { id: again.undo.entry_id });
    const third = await backend.vocabularySuggestionAccept(pair);
    if (third.kind !== "accepted") throw new Error(JSON.stringify(third));
    await backend.invoke("dictionary_remove", { id: third.undo.entry_id });
    expect(await backend.vocabularySuggestionUndo(third.undo.id)).toEqual({ kind: "gone" });
    backend.destroy();
  });

  it("starts from the ignored pairs it is given, oldest first; 取消忽略 works for a pair no take has", async () => {
    const ignored = [
      { heard: "集成", polished: "继承", at_ms: T - 86_400_000 },
      { heard: "非", polished: "飞", at_ms: T - 60_000 },
    ];
    const backend = new MockBackend({ now: () => T, history: rows, vocabularyIgnored: ignored });
    expect(backend.peek().vocabulary_ignored).toEqual(ignored);
    expect(await heard(backend)).toEqual(["维他命"]);
    await backend.invoke("vocabulary_suggestion_unignore", { heard: "集成", polished: "继承" });
    expect(backend.peek().vocabulary_ignored).toEqual([ignored[1]]);
    expect(await heard(backend)).toEqual(["维他命"]);
    backend.destroy();
  });

  it("忽略 and 取消忽略 ride on the ignored list; the rules' hints; history off is its own answer", async () => {
    const backend = new MockBackend({ now: () => T, history: rows });
    const events = collect(backend);
    await backend.invoke("vocabulary_suggestion_ignore", { heard: "非", polished: "飞" });
    expect(backend.peek().vocabulary_ignored).toEqual([{ heard: "非", polished: "飞", at_ms: T }]);
    expect(events.some((e) => e.type === "vocabulary_ignored")).toBe(true);
    expect(await heard(backend)).toEqual(["维他命"]);
    await backend.invoke("vocabulary_suggestion_ignore", { heard: "非", polished: "飞" });
    expect(backend.peek().vocabulary_ignored).toHaveLength(1);
    await backend.invoke("vocabulary_suggestion_unignore", { heard: "非", polished: "飞" });
    expect(backend.peek().vocabulary_ignored).toEqual([]);
    expect(await heard(backend)).toEqual(["非书", "维他命"]);
    await expect(
      backend.invoke("vocabulary_suggestion_ignore", { heard: "同", polished: "同" }),
    ).rejects.toThrow(/前后相同/);
    expect(await backend.rulesWarnings()).toEqual([]);
    const feishu = {
      name: "一",
      kind: "literal" as const,
      pattern: "非书",
      replacement: "飞书",
      case_sensitive: true,
      enabled: true,
    };
    await backend.invoke("rules_add", { rule: feishu });
    await backend.invoke("rules_add", { rule: { ...feishu, name: "二" } });
    expect((await backend.rulesWarnings()).map((w) => w.kind)).toEqual(["duplicate", "duplicate"]);
    await backend.invoke("settings_set_history", { enabled: false, keep: 20_000 });
    expect(await backend.vocabularySuggestions()).toEqual({ status: "history_off" });
    backend.destroy();
  });

  it("counts the suggestions seen twice or more; a batch 加入词典 answers for each pick with one new dictionary, and 撤销 puts it back", async () => {
    const backend = new MockBackend({ now: () => T, history: rows });
    expect(await backend.vocabularySuggestions()).toMatchObject({ total: 2, repeated: 1 });
    const events = collect(backend);
    const id = rows[1]?.id ?? "";
    const outcome = await backend.vocabularySuggestionsAccept([
      { heard: "非书", polished: "飞书", history_id: id },
      { heard: " 维他命 ", polished: "Voltip", history_id: id },
      { heard: "飞输", polished: "飞书", history_id: id },
      { heard: "非书", polished: "飞书", history_id: id },
    ]);
    const dictionary = backend.peek().dictionary;
    expect(dictionary.map((e) => [e.term, e.heard_as])).toEqual([
      ["飞书", ["非书", "飞输"]],
      ["Voltip", ["维他命"]],
    ]);
    expect(outcome.items.map((i) => (i.kind === "accepted" ? i.term : i.refusal))).toEqual([
      "飞书",
      "Voltip",
      "飞书",
      { kind: "entry", entry_id: dictionary[0]?.id, term: "飞书", clash: "heard_taken" },
    ]);
    expect(events.filter((e) => e.type === "dictionary")).toHaveLength(1);
    if (outcome.undo === null) throw new Error("no undo");
    expect(await backend.vocabularySuggestionsUndo(outcome.undo)).toEqual({ kind: "undone" });
    expect(backend.peek().dictionary).toEqual([]);
    expect(await backend.vocabularySuggestionsUndo(outcome.undo)).toEqual({ kind: "expired" });
    // An entry the batch made, changed since: nothing is undone and the answer names it.
    const again = await backend.vocabularySuggestionsAccept([
      { heard: "非书", polished: "飞书", history_id: id },
    ]);
    const made = backend.peek().dictionary[0];
    if (again.undo === null || made === undefined) throw new Error("not accepted");
    await backend.invoke("dictionary_update", {
      id: made.id,
      entry: { term: "飞书", heard_as: ["非书", "飞输"], enabled: true },
    });
    expect(await backend.vocabularySuggestionsUndo(again.undo)).toEqual({
      kind: "changed",
      term: "飞书",
    });
    expect(backend.peek().dictionary).toHaveLength(1);
    const none = await backend.vocabularySuggestionsAccept([
      { heard: "非书", polished: "飞书", history_id: id },
    ]);
    expect([none.items[0]?.kind, none.undo]).toEqual(["refused", null]);
    for (const pairs of [
      [],
      Array.from({ length: 201 }, (_, i) => ({
        heard: `听成${i}`,
        polished: "写成",
        history_id: id,
      })),
    ]) {
      await expect(backend.vocabularySuggestionsAccept(pairs)).rejects.toThrow(
        "vocabulary_suggestions_accept: pairs 1–200",
      );
    }
    await expect(
      backend.vocabularySuggestionsAccept([{ heard: "同", polished: "同", history_id: id }]),
    ).rejects.toThrow(/前后相同/);
    await expect(
      backend.vocabularySuggestionsAccept([{ heard: "a", polished: "b", history_id: "nope" }]),
    ).rejects.toThrow(/UUID/);
    await expect(backend.vocabularySuggestionsUndo("nope")).rejects.toThrow(/UUID/);
    backend.destroy();
  });

  it("the sample takes for screenshots give suggestions seen twice or more, some seen once, and the user's corrections", async () => {
    const takes = [...sampleHistory(T), ...sampleSuggestionTakes(T)];
    const times = takes.map((t) => t.at_ms);
    // Newest first, as the history store keeps them.
    expect(times.every((t, i) => i === 0 || (times[i - 1] ?? 0) >= t)).toBe(true);
    expect(new Set(takes.map((t) => t.id)).size).toBe(takes.length);
    const backend = new MockBackend({ now: () => T, history: takes });
    const answer = await backend.vocabularySuggestions();
    if (answer.status !== "ready") throw new Error(answer.status);
    expect(
      answer.pairs.map((p) => [p.heard, p.polished, p.count, p.from_edits]).slice(0, 4),
    ).toEqual([
      ["维他命", "Voltip", 5, 1],
      ["库伯内提斯", "Kubernetes", 3, 0],
      ["瑞迪斯", "Redis", 2, 0],
      ["泰普斯克瑞普特", "TypeScript", 2, 0],
    ]);
    // docs/dictation.md §35: a correction seen once is suggested too, and one 自动跟踪 read (§35.10).
    expect(answer.pairs.find((p) => p.heard === "Quinn for")).toMatchObject({
      polished: "Qwen 4",
      count: 1,
      from_edits: 1,
      from_follow: 0,
    });
    expect(answer.pairs.find((p) => p.heard === "千问四")).toMatchObject({
      polished: "Qwen 4",
      count: 1,
      from_edits: 0,
      from_follow: 1,
    });
    expect([answer.repeated, answer.total, answer.edited]).toEqual([6, 10, 3]);
    backend.destroy();
  });

  it("a batch 忽略 puts its pairs on the list once, with one new list, and 撤销 takes them off again", async () => {
    const earlier = { heard: "集成", polished: "继承", at_ms: T - 60_000 };
    const backend = new MockBackend({ now: () => T, history: rows, vocabularyIgnored: [earlier] });
    const events = collect(backend);
    const outcome = await backend.vocabularySuggestionsIgnore([
      { heard: "非", polished: "飞" },
      { heard: "集成", polished: "继承" },
      { heard: " 维他命 ", polished: "Voltip" },
    ]);
    if (outcome.kind !== "ignored") throw new Error(JSON.stringify(outcome));
    expect(backend.peek().vocabulary_ignored).toEqual([
      earlier,
      { heard: "非", polished: "飞", at_ms: T },
      { heard: "维他命", polished: "Voltip", at_ms: T },
    ]);
    expect(events.filter((e) => e.type === "vocabulary_ignored")).toHaveLength(1);
    expect(await heard(backend)).toEqual([]);
    expect(await backend.vocabularySuggestionsUndo(outcome.undo)).toEqual({ kind: "undone" });
    expect(backend.peek().vocabulary_ignored).toEqual([earlier]);
    expect(await heard(backend)).toEqual(["非书", "维他命"]);
    expect(await backend.vocabularySuggestionsUndo(outcome.undo)).toEqual({ kind: "expired" });
    await expect(backend.vocabularySuggestionsIgnore([])).rejects.toThrow(
      "vocabulary_suggestions_ignore: pairs 1–200",
    );
    await expect(
      backend.vocabularySuggestionsIgnore([
        { heard: "非", polished: "飞" },
        { heard: "", polished: "x" },
      ]),
    ).rejects.toThrow(/不能为空/);
    expect(backend.peek().vocabulary_ignored).toEqual([earlier]);
    backend.destroy();
  });

  it("regression: 撤销 of a batch 忽略 on a full ignored list puts back the pairs it pushed out", async () => {
    const full = Array.from({ length: MAX_IGNORED }, (_, i) => ({
      heard: `听成${i}`,
      polished: "正确",
      at_ms: 1 + i,
    }));
    const backend = new MockBackend({ now: () => T, history: rows, vocabularyIgnored: full });
    const outcome = await backend.vocabularySuggestionsIgnore([
      { heard: "非", polished: "飞" },
      { heard: "维他命", polished: "Voltip" },
    ]);
    if (outcome.kind !== "ignored") throw new Error(JSON.stringify(outcome));
    const during = backend.peek().vocabulary_ignored;
    expect(during).toHaveLength(MAX_IGNORED);
    expect(during[0]?.heard).toBe("听成2");
    expect(await backend.vocabularySuggestionsUndo(outcome.undo)).toEqual({ kind: "undone" });
    expect(backend.peek().vocabulary_ignored).toEqual(full);
    backend.destroy();
  });

  it("regression: two batches 忽略 on a full list taken back out of order keep the oldest first", async () => {
    const full = Array.from({ length: MAX_IGNORED }, (_, i) => ({
      heard: `听成${i}`,
      polished: "正确",
      at_ms: 1,
    }));
    const backend = new MockBackend({ now: () => T, history: rows, vocabularyIgnored: full });
    const undos: string[] = [];
    for (const said of ["新A", "新B"]) {
      const outcome = await backend.vocabularySuggestionsIgnore([
        { heard: said, polished: "正确" },
      ]);
      if (outcome.kind !== "ignored") throw new Error(JSON.stringify(outcome));
      undos.push(outcome.undo);
    }
    for (const undo of undos) {
      expect(await backend.vocabularySuggestionsUndo(undo)).toEqual({ kind: "undone" });
    }
    expect(backend.peek().vocabulary_ignored).toEqual(full);
    await backend.invoke("vocabulary_suggestion_ignore", { heard: "再忽略", polished: "正确" });
    expect(backend.peek().vocabulary_ignored.slice(0, MAX_IGNORED - 1)).toEqual(full.slice(1));
    backend.destroy();
  });

  it("regression: eleven batches of 200 on a full list taken back as 1, 11, 10, …, 2 leave the list as before", async () => {
    const full = Array.from({ length: MAX_IGNORED }, (_, i) => ({
      heard: `听成${i}`,
      polished: "正确",
      at_ms: 1,
    }));
    const backend = new MockBackend({ now: () => T, history: rows, vocabularyIgnored: full });
    const undos: string[] = [];
    for (let b = 0; b < 11; b += 1) {
      const batch = Array.from({ length: 200 }, (_, i) => ({
        heard: `批${b}-${i}`,
        polished: "正确",
      }));
      const outcome = await backend.vocabularySuggestionsIgnore(batch);
      if (outcome.kind !== "ignored") throw new Error(JSON.stringify(outcome));
      undos.push(outcome.undo);
    }
    for (const b of [0, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]) {
      expect(await backend.vocabularySuggestionsUndo(undos[b] ?? "")).toEqual({ kind: "undone" });
    }
    expect(backend.peek().vocabulary_ignored).toEqual(full);
    backend.destroy();
  });
});

describe("MockBackend local service (docs/dictation.md section 23.6)", () => {
  it("a listener that starts is starting first, then running or failed; other changes are not", async () => {
    const backend = new MockBackend();
    const events = collect(backend);
    const phases = () =>
      events.filter((e) => e.type === "serve").map((e) => (e.type === "serve" ? e.phase : ""));
    await backend.invoke("settings_set_serve", {
      enabled: true,
      port: 47840,
      preset: null,
      scene: null,
    });
    expect(phases()).toEqual(["starting", "running"]);
    await backend.invoke("settings_set_serve", {
      enabled: true,
      port: 47840,
      preset: "prompt",
      scene: null,
    });
    expect(phases()).toEqual(["starting", "running", "running"]);
    await backend.invoke("settings_set_serve", {
      enabled: true,
      port: MOCK_TAKEN_PORTS[0] ?? 47999,
      preset: null,
      scene: null,
    });
    expect(phases().slice(-2)).toEqual(["starting", "failed"]);
    await backend.invoke("settings_set_serve", {
      enabled: false,
      port: 47840,
      preset: null,
      scene: null,
    });
    expect(phases().at(-1)).toBe("off");
    backend.destroy();
  });
});

describe("MockBackend audio cache (docs/dictation.md §26)", () => {
  const T0 = 1_758_700_000_000;
  let clock = T0;
  beforeEach(() => {
    clock = T0;
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const tick = (ms: number) => {
    clock += ms;
    vi.advanceTimersByTime(ms);
  };
  const take = async (backend: MockBackend) => {
    await backend.invoke("dictation_start");
    tick(MOCK_MIC_READY_MS + 2000);
    await backend.invoke("dictation_stop");
    tick(backend.peek().settings.extra_recording_ms);
  };

  it("keeps a take's recording before it is recognised and links it to the entry", async () => {
    const backend = new MockBackend({ now: () => clock, history: [] });
    await take(backend);
    const [kept] = backend.peek().audio_cache.recordings;
    expect(kept?.status).toEqual({ kind: "pending" });
    expect(backend.peek().dictation.recording).toBe(kept?.id);
    tick(MOCK_ASR_MS + MOCK_REFINE_MS);
    const entry = backend.peek().history_recent[0];
    expect(backend.peek().audio_cache.recordings[0]?.status).toEqual({
      kind: "recognized",
      entry: entry?.id,
    });
    expect(backend.peek().audio_cache.bytes).toBe(kept?.bytes);
    tick(MOCK_DICTATION_DWELL_MS);
    expect(backend.peek().dictation.recording).toBeUndefined();
  });

  it("keeps a take past two minutes compressed, also one cancelled while it records (§26.3)", async () => {
    const backend = new MockBackend({ now: () => clock, history: [] });
    // `tick` moves the clock before the timers: the device's ready mark gets its own step.
    await backend.invoke("dictation_start");
    tick(MOCK_MIC_READY_MS);
    tick(MOCK_IN_MEMORY_MS + 60_000);
    await backend.invoke("dictation_stop");
    tick(backend.peek().settings.extra_recording_ms);
    const [long] = backend.peek().audio_cache.recordings;
    expect(long?.format).toBe("opus");
    const seconds = (long?.duration_ms ?? 0) / 1000;
    expect(seconds).toBeGreaterThan(MOCK_IN_MEMORY_MS / 1000);
    expect(long?.bytes).toBe(Math.round(seconds * MOCK_OPUS_BYTES_PER_SECOND));
    tick(MOCK_ASR_MS + MOCK_REFINE_MS + MOCK_DICTATION_DWELL_MS);
    expect(backend.peek().audio_cache.recordings[0]?.status.kind).toBe("recognized");
    // Cancelled while it records: nothing within two minutes, the copy past them.
    await backend.invoke("dictation_start");
    tick(MOCK_MIC_READY_MS);
    tick(30_000);
    await backend.invoke("dictation_cancel");
    tick(MOCK_DICTATION_DWELL_MS);
    expect(backend.peek().audio_cache.recordings).toHaveLength(1);
    await backend.invoke("dictation_start");
    tick(MOCK_MIC_READY_MS);
    tick(MOCK_IN_MEMORY_MS + 1000);
    await backend.invoke("dictation_cancel");
    const [cancelled] = backend.peek().audio_cache.recordings;
    expect(cancelled?.status).toEqual({ kind: "cancelled" });
    expect(cancelled?.format).toBe("opus");
    expect(backend.peek().dictation.recording).toBe(cancelled?.id);
    expect(backend.peek().audio_cache.recordings).toHaveLength(2);
  });

  it("validates the settings like the core, and tighter limits drop the oldest", async () => {
    const recordings = Array.from({ length: 4 }, (_, i) => ({
      id: `r${i}`,
      at_ms: T0 - i,
      duration_ms: 3000,
      bytes: 40_000_000,
      status: { kind: "cancelled" as const },
    }));
    const backend = new MockBackend({ now: () => clock, audioCache: recordings });
    const events = collect(backend);
    await backend.invoke("settings_set_audio_cache", { enabled: true, keep: 0, maxMb: 200 });
    await backend.invoke("settings_set_audio_cache", { enabled: true, keep: 20, maxMb: 20 });
    expect(events).toEqual([
      { type: "error", message: "audio_cache.keep: 1–200" },
      { type: "error", message: "audio_cache.max_mb: 50–10000" },
    ]);
    expect(backend.peek().settings.audio_cache).toEqual({ enabled: true, keep: 20, max_mb: 200 });
    await backend.invoke("settings_set_audio_cache", { enabled: true, keep: 3, maxMb: 100 });
    // Three fit the count, two fit 100 MB.
    expect(backend.peek().audio_cache.recordings.map((r) => r.id)).toEqual(["r0", "r1"]);
    await backend.invoke("audio_cache_delete", { id: "r1" });
    expect(backend.peek().audio_cache.recordings.map((r) => r.id)).toEqual(["r0"]);
    await backend.invoke("audio_cache_clear");
    expect(backend.peek().audio_cache).toEqual({ available: true, recordings: [], bytes: 0 });
  });

  it("重新识别 refuses a recording the cache no longer holds and a second take", async () => {
    const backend = new MockBackend({
      now: () => clock,
      history: [],
      audioCache: [
        { id: "r1", at_ms: T0, duration_ms: 3000, bytes: 96_044, status: { kind: "cancelled" } },
      ],
    });
    const events = collect(backend);
    await backend.invoke("audio_retake", { id: "gone" });
    expect(events).toContainEqual({ type: "error", message: "这段录音已不在录音缓存中" });
    await backend.invoke("audio_retake", { id: "r1" });
    expect(backend.peek().dictation).toMatchObject({
      recording: "r1",
      retake: true,
      phase: { phase: "processing" },
    });
    await backend.invoke("audio_retake", { id: "r1" });
    expect(events).toContainEqual({ type: "error", message: "已有听写正在进行" });
    tick(MOCK_ASR_MS + MOCK_REFINE_MS);
    expect(backend.peek().dictation.phase).toMatchObject({ phase: "done", via: "clipboard" });
    expect(backend.peek().history_recent[0]?.outcome).toEqual({
      kind: "inserted",
      via: "clipboard",
    });
  });

  it("重新识别 on chosen models runs that take on them and leaves the settings (§26.4)", async () => {
    const engines = {
      ...defaultEngineSettings(),
      providers: { custom: { asr_url: "https://asr.example.test", asr_model: "whisper-1" } },
    };
    const backend = new MockBackend({
      now: () => clock,
      history: [],
      settings: { engines },
      audioCache: [
        { id: "r1", at_ms: T0, duration_ms: 3000, bytes: 96_044, status: { kind: "cancelled" } },
      ],
    });
    const events = collect(backend);
    // Groq without a key cannot run: refused, nothing starts.
    await backend.invoke("audio_retake", {
      id: "r1",
      asr: { kind: "remote", provider: "groq", model: "whisper-large-v3" },
    });
    expect(events).toContainEqual({ type: "error", message: MOCK_RETAKE_NOT_READY });
    expect(backend.peek().dictation.phase.phase).toBe("idle");
    await backend.invoke("audio_retake", {
      id: "r1",
      asr: { kind: "remote", provider: "custom", model: "whisper-2" },
      refine: { kind: "off" },
    });
    tick(MOCK_ASR_MS);
    const [entry] = backend.peek().history_recent;
    expect(entry).toMatchObject({ asr_model: "whisper-2", refined: false });
    expect(entry?.refine_model).toBeUndefined();
    expect(backend.peek().settings.engines).toEqual(engines);
    expect(backend.peek().engines.asr_provider).toBe("builtin");
  });

  it("试识别 recognises the newest kept WAV with the settings and delivers nothing (§30.5)", async () => {
    const backend = new MockBackend({
      now: () => clock,
      history: [],
      audioCache: [
        {
          id: "long",
          at_ms: T0,
          duration_ms: 300_000,
          bytes: 2_000_000,
          status: { kind: "cancelled" },
          format: "opus",
        },
        {
          id: "r1",
          at_ms: T0 - 1,
          duration_ms: 3000,
          bytes: 96_044,
          status: { kind: "cancelled" },
        },
      ],
    });
    const events = collect(backend);
    await backend.invoke("recognition_trial");
    expect(backend.peek().recognition_trial).toEqual({
      state: "running",
      recording: "r1",
      started_at: T0,
    });
    await backend.invoke("recognition_trial");
    expect(events).toContainEqual({ type: "error", message: MOCK_TRIAL_BUSY });
    tick(MOCK_ASR_MS + MOCK_REFINE_MS);
    expect(backend.peek().recognition_trial).toMatchObject({
      state: "done",
      recording: "r1",
      recorded_at_ms: T0 - 1,
      duration_ms: 3000,
      raw_text: MOCK_DICTATION_RAW,
      text: MOCK_DICTATION_TEXT,
      refined: true,
      asr_provider: "builtin",
      glossary_sent: false,
      elapsed_ms: MOCK_ASR_MS + MOCK_REFINE_MS,
    });
    expect(backend.peek().history_recent).toEqual([]);
    expect(backend.peek().dictation.phase.phase).toBe("idle");
    expect(backend.peek().audio_cache.recordings.map((r) => r.status.kind)).toEqual([
      "cancelled",
      "cancelled",
    ]);
  });

  it("regression: 试识别 in 边说边输入 runs no clean-up, as a take there runs none (§12, §30.5)", async () => {
    const recording = {
      id: "r1",
      at_ms: T0,
      duration_ms: 3000,
      bytes: 96_044,
      app: { id: "slack", name: "Slack" },
      status: { kind: "cancelled" as const },
    };
    const global = new MockBackend({
      now: () => clock,
      history: [],
      settings: { engines: { ...defaultEngineSettings(), output_mode: "live_inject" } },
      engines: { effective_output_mode: "live_inject" },
      audioCache: [recording],
    });
    expect(global.peek().settings.engines.refine_enabled).toBe(true);
    await global.invoke("recognition_trial");
    tick(MOCK_ASR_MS);
    const trial = global.peek().recognition_trial;
    expect(trial).toMatchObject({
      state: "done",
      refined: false,
      live_inject: true,
      elapsed_ms: MOCK_ASR_MS,
    });
    expect(trial).not.toHaveProperty("refine_failure");
    expect(trial).not.toHaveProperty("refine_model");
    // A scene of the recording's application that types as one speaks, with the live preview ready.
    const scene = new MockBackend({
      now: () => clock,
      history: [],
      engines: { live_ready: true },
      scenes: [
        {
          id: "00000000-0000-4000-8000-000000000001",
          name: "聊天",
          enabled: true,
          match: { apps: ["slack"], title_contains: [] },
          overrides: { output_mode: "live_inject" },
          created_at_ms: 1,
          updated_at_ms: 1,
        },
      ],
      audioCache: [recording],
    });
    expect(scene.peek().engines.effective_output_mode).toBe("whole_take");
    await scene.invoke("recognition_trial");
    tick(MOCK_ASR_MS);
    expect(scene.peek().recognition_trial).toMatchObject({
      state: "done",
      refined: false,
      live_inject: true,
    });
    // Without the live preview the scene's mode cannot be served, and the take is cleaned up.
    const unserved = new MockBackend({
      now: () => clock,
      history: [],
      scenes: scene.peek().scenes.filter((s) => s.builtin === undefined),
      audioCache: [recording],
    });
    await unserved.invoke("recognition_trial");
    tick(MOCK_ASR_MS + MOCK_REFINE_MS);
    const cleaned = unserved.peek().recognition_trial;
    expect(cleaned).toMatchObject({ state: "done", refined: true });
    expect(cleaned).not.toHaveProperty("live_inject");
  });

  it("试识别 says when there is no recording, or no recogniser, to try", async () => {
    const backend = new MockBackend({ now: () => clock, history: [], audioCache: [] });
    await backend.invoke("recognition_trial");
    expect(backend.peek().recognition_trial).toEqual({
      state: "failed",
      failure: { kind: "no_recording" },
    });
    const engines = { ...defaultEngineSettings(), asr_provider: "groq" as const };
    const unready = new MockBackend({
      now: () => clock,
      history: [],
      settings: { engines },
      audioCache: [
        { id: "r1", at_ms: T0, duration_ms: 3000, bytes: 96_044, status: { kind: "cancelled" } },
      ],
    });
    await unready.invoke("recognition_trial");
    expect(unready.peek().recognition_trial).toEqual({
      state: "failed",
      recording: "r1",
      failure: { kind: "failed", code: "asr", message: `asr: ${MOCK_RETAKE_NOT_READY}` },
    });
  });

  it("keeps nothing with the history off or on a phone", async () => {
    const off = new MockBackend({
      now: () => clock,
      history: [],
      settings: { history: { enabled: false, keep: 200 } },
    });
    await take(off);
    expect(off.peek().audio_cache.recordings).toEqual([]);
    const phone = new MockBackend({ now: () => clock, role: "phone" });
    expect(phone.peek().audio_cache.available).toBe(false);
  });
});

describe("MockBackend file import (docs/dictation.md §31)", () => {
  const T0 = 1_758_700_000_000;
  let clock = T0;
  beforeEach(() => {
    clock = T0;
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const tick = (ms: number) => {
    clock += ms;
    vi.advanceTimersByTime(ms);
  };
  const STEP = MOCK_IMPORT_STEP_MS;
  /** `MOCK_IMPORT_FILE`'s segments. */
  const SEGMENTS = Math.ceil(MOCK_IMPORT_FILE.duration_ms / MOCK_IMPORT_SEGMENT_MS);
  /** A job's steps: four quarters of decoding after its start, the start of recognition, a step
   *  per segment, then the entry. */
  const WHOLE = 6 + SEGMENTS;
  const groq = { kind: "remote", provider: "groq", model: "whisper-large-v3" } as const;
  const polish = { provider: "groq", model: "llama-3.3-70b-versatile" } as const;
  const keyed = (options: ConstructorParameters<typeof MockBackend>[0] = {}) =>
    new MockBackend({
      now: () => clock,
      history: [],
      providerKeys: [
        { provider: "groq", kind: "asr" },
        { provider: "groq", kind: "llm" },
      ],
      ...options,
    });
  const jobs = (backend: MockBackend) => backend.peek().imports.jobs;

  it("imports a file into one history entry whose segments keep their times", async () => {
    const backend = keyed();
    const engines = backend.peek().settings.engines;
    expect(backend.peek().imports).toEqual({
      available: true,
      extensions: [...MOCK_IMPORT_EXTENSIONS],
      jobs: [],
    });
    const events = collect(backend);
    await backend.invoke("import_add", {
      paths: [`${MOCK_IMPORT_DIR}/team-sync.mp4`],
      asr: groq,
      language: " zh ",
    });
    expect(jobs(backend)[0]).toMatchObject({
      name: "team-sync.mp4",
      size: MOCK_IMPORT_FILE.size,
      paused: false,
      state: { kind: "decoding" },
    });
    tick(STEP);
    expect(jobs(backend)[0]).toMatchObject({
      duration_ms: MOCK_IMPORT_FILE.duration_ms,
      state: { kind: "decoding", pct: 25 },
    });
    tick(4 * STEP);
    expect(jobs(backend)[0]?.state).toEqual({ kind: "recognizing", done: 0, total: SEGMENTS });
    tick(STEP);
    expect(jobs(backend)[0]?.state).toEqual({ kind: "recognizing", done: 1, total: SEGMENTS });
    tick((SEGMENTS - 1) * STEP);
    expect(jobs(backend)[0]?.state.kind).toBe("recognizing");
    tick(STEP);
    const [entry] = backend.peek().history_recent;
    expect(jobs(backend)[0]?.state).toEqual({ kind: "done", entry: entry?.id, polish_failed: 0 });
    expect(entry).toMatchObject({
      file: { name: "team-sync.mp4", duration_ms: MOCK_IMPORT_FILE.duration_ms },
      refined: false,
      asr_model: "whisper-large-v3",
      duration_ms: MOCK_IMPORT_FILE.duration_ms,
      outcome: { kind: "inserted", via: "clipboard" },
      kind: "dictation",
    });
    expect(entry?.refine_model).toBeUndefined();
    expect(entry?.segments).toHaveLength(SEGMENTS);
    expect(entry?.segments?.[1]).toEqual({
      text: MOCK_IMPORT_SEGMENTS[1]?.raw,
      start_ms: MOCK_IMPORT_SEGMENT_MS,
      end_ms: 2 * MOCK_IMPORT_SEGMENT_MS,
    });
    expect(entry?.segments?.at(-1)?.end_ms).toBe(MOCK_IMPORT_FILE.duration_ms);
    // The queue went out as events, the query answers it, and the settings stayed.
    expect(events.filter((e) => e.type === "imports").length).toBeGreaterThan(SEGMENTS);
    expect(await backend.importsState()).toEqual(backend.peek().imports);
    expect(backend.peek().settings.engines).toEqual(engines);
  });

  it("polishes each segment with the chosen model when asked", async () => {
    const backend = keyed();
    await backend.invoke("import_add", { paths: ["/v/a.m4a"], asr: groq, refine: polish });
    tick((5 + SEGMENTS) * STEP);
    expect(jobs(backend)[0]?.state).toEqual({ kind: "polishing", done: 0, total: SEGMENTS });
    tick(STEP);
    expect(jobs(backend)[0]?.state).toEqual({ kind: "polishing", done: 1, total: SEGMENTS });
    tick(SEGMENTS * STEP);
    const [entry] = backend.peek().history_recent;
    expect(jobs(backend)[0]?.state.kind).toBe("done");
    expect(entry).toMatchObject({
      refined: true,
      refine_model: polish.model,
      preset: { id: "proofread" },
    });
    expect(entry?.segments?.[0]).toEqual({
      text: MOCK_IMPORT_SEGMENTS[0]?.raw,
      refined: MOCK_IMPORT_SEGMENTS[0]?.refined,
      start_ms: 0,
      end_ms: MOCK_IMPORT_SEGMENT_MS,
    });
    expect(entry?.text.startsWith(MOCK_IMPORT_SEGMENTS[0]?.refined ?? "?")).toBe(true);
    expect(entry?.raw_text.startsWith(MOCK_IMPORT_SEGMENTS[0]?.raw ?? "?")).toBe(true);
  });

  it("applies the dictionary and the rules to each segment", async () => {
    const backend = keyed({
      dictionary: [
        {
          id: "00000000-0000-4000-8000-000000000001",
          term: "灰度发布",
          heard_as: ["灰度"],
          enabled: true,
          source: { kind: "manual" },
          created_at_ms: 0,
          updated_at_ms: 0,
        },
      ],
    });
    await backend.invoke("import_add", { paths: ["/v/a.m4a"], asr: groq });
    tick(WHOLE * STEP);
    const [entry] = backend.peek().history_recent;
    expect(entry?.file?.name).toBe("a.m4a");
    expect(entry?.text).toContain("灰度发布");
    expect(entry?.raw_text).not.toContain("灰度发布");
    expect(entry?.vocabulary?.corrections.length).toBeGreaterThan(0);
  });

  it("refuses the built-in service, models that cannot run, the history off and the phone", async () => {
    const plain = new MockBackend({ now: () => clock, history: [] });
    const events = collect(plain);
    const builtin = { kind: "remote", provider: "builtin", model: MOCK_ENGINE_BUILTIN.asr_model };
    await plain.invoke("import_add", { paths: ["/a.mp3"], asr: builtin } as never);
    await plain.invoke("import_add", { paths: ["/a.mp3"], asr: groq });
    await plain.invoke("import_add", {
      paths: ["/a.mp3"],
      asr: { kind: "local", id: "sense-voice-small" },
    });
    expect(events).toEqual([
      { type: "error", message: MOCK_IMPORT_BUILTIN },
      { type: "error", message: MOCK_IMPORT_NO_KEY },
      { type: "error", message: MOCK_RETAKE_NOT_READY },
    ]);
    const backend = keyed();
    const refused = collect(backend);
    await backend.invoke("import_add", {
      paths: ["/a.mp3"],
      asr: groq,
      refine: { provider: "builtin", model: MOCK_ENGINE_BUILTIN.refine_model },
    });
    await backend.invoke("settings_set_history", { enabled: false, keep: 200 });
    await backend.invoke("import_add", { paths: ["/a.mp3"], asr: groq });
    expect(refused.filter((e) => e.type === "error")).toEqual([
      { type: "error", message: MOCK_IMPORT_BUILTIN },
      { type: "error", message: MOCK_IMPORT_HISTORY_OFF },
    ]);
    expect(jobs(plain)).toEqual([]);
    expect(jobs(backend)).toEqual([]);
    const phone = new MockBackend({ now: () => clock, role: "phone" });
    const said = collect(phone);
    expect(phone.peek().imports).toEqual({ available: false, extensions: [], jobs: [] });
    await phone.invoke("import_add", { paths: ["/a.mp3"], asr: groq });
    expect(said).toEqual([{ type: "error", message: MOCK_IMPORT_UNAVAILABLE }]);
    expect(await phone.importPick("t", "m", "a")).toEqual([]);
  });

  it("takes a custom endpoint and Ollama without a key, a cloud provider only with the user's key", async () => {
    // docs/dictation.md §31.4 (user decision D20), as the core: a custom endpoint and Ollama are
    // the user's own as configured; a provider that needs a key is not without the user's.
    const settings = {
      engines: {
        ...defaultEngineSettings(),
        providers: {
          custom: { asr_url: "https://asr.example.test/v1", asr_model: "my-asr" },
          ollama: { llm_model: "qwen3:8b" },
        },
      },
    };
    const backend = new MockBackend({ now: () => clock, history: [], settings });
    const events = collect(backend);
    const custom = { kind: "remote", provider: "custom", model: "my-asr" } as const;
    await backend.invoke("import_add", { paths: ["/a.mp3"], asr: groq });
    await backend.invoke("import_add", {
      paths: ["/a.mp3"],
      asr: custom,
      refine: { provider: "deepseek", model: "deepseek-flash" },
    });
    expect(events).toEqual([
      { type: "error", message: MOCK_IMPORT_NO_KEY },
      { type: "error", message: MOCK_IMPORT_NO_KEY },
    ]);
    expect(jobs(backend)).toEqual([]);
    await backend.invoke("import_add", {
      paths: ["/a.mp3"],
      asr: custom,
      refine: { provider: "ollama", model: "qwen3:8b" },
    });
    expect(events.filter((e) => e.type === "error")).toHaveLength(2);
    expect(jobs(backend).map((j) => j.name)).toEqual(["a.mp3"]);
    // Recognised, then polished segment by segment.
    tick((WHOLE + SEGMENTS) * STEP);
    expect(jobs(backend)[0]?.state.kind).toBe("done");
    expect(backend.peek().history_recent[0]?.refine_model).toBe("qwen3:8b");
  });

  it("runs on an installed local model, named as the catalogue names it", async () => {
    const id = "sense-voice-small";
    const backend = new MockBackend({
      now: () => clock,
      history: [],
      models: { [id]: { kind: "installed", path: `${MOCK_MODELS_ROOT}/${id}`, installed_at: 1 } },
    });
    await backend.invoke("import_add", { paths: ["/v/a.wav"], asr: { kind: "local", id } });
    tick(WHOLE * STEP);
    expect(backend.peek().history_recent[0]?.asr_model).toBe(
      MOCK_MODEL_CATALOGUE.find((m) => m.id === id)?.name,
    );
  });

  it("a failed import does not hold up the next, and its retry goes on from its segment", async () => {
    const backend = keyed();
    const failure = { code: "recognition", detail: "服务暂时不可用" } as const;
    backend.simulateImportFile("/v/a.mp4", { failure, failAt: 2 });
    await backend.invoke("import_add", { paths: ["/v/a.mp4", "/v/b.mp3"], asr: groq });
    expect(jobs(backend)[1]?.state).toEqual({ kind: "queued" });
    // Decoding, the start of recognition, two segments; the third fails.
    tick(8 * STEP);
    const [a, b] = jobs(backend);
    expect(a?.state).toEqual({ kind: "failed", failure, resumable: true });
    expect(b?.state).toEqual({ kind: "decoding" });
    tick(WHOLE * STEP);
    expect(jobs(backend)[1]?.state.kind).toBe("done");
    await backend.invoke("import_retry", { id: a?.id ?? "" });
    // It goes on from the third segment, without decoding again.
    expect(jobs(backend)[0]?.state).toEqual({ kind: "recognizing", done: 2, total: SEGMENTS });
    tick((SEGMENTS - 2 + 1) * STEP);
    expect(jobs(backend)[0]?.state.kind).toBe("done");
    expect(backend.peek().history_recent).toHaveLength(2);
    // Retrying a job that did not fail does nothing.
    await backend.invoke("import_retry", { id: a?.id ?? "" });
    expect(jobs(backend)[0]?.state.kind).toBe("done");
  });

  it("a file that cannot be decoded fails with its reason, and its retry starts again", async () => {
    const backend = keyed();
    const codec = { code: "unsupported_codec", codec: "AC-3" } as const;
    backend.simulateImportFile("/v/c.mkv", { failure: codec });
    backend.simulateImportFile("/v/quiet.wav", { failure: { code: "no_speech" } });
    await backend.invoke("import_add", { paths: ["/v/c.mkv", "/v/quiet.wav"], asr: groq });
    tick(STEP);
    expect(jobs(backend)[0]?.state).toEqual({ kind: "failed", failure: codec, resumable: false });
    tick(WHOLE * STEP);
    expect(jobs(backend)[1]?.state).toEqual({
      kind: "failed",
      failure: { code: "no_speech" },
      resumable: false,
    });
    await backend.invoke("import_retry", { id: jobs(backend)[0]?.id ?? "" });
    expect(jobs(backend)[0]?.state).toEqual({ kind: "decoding" });
    expect(backend.peek().history_recent).toEqual([]);
  });

  it("取消 stops a running import and leaves nothing; 移除 takes a finished one out", async () => {
    const backend = keyed();
    await backend.invoke("import_add", { paths: ["/v/a.mp4", "/v/b.mp4"], asr: groq });
    tick(6 * STEP);
    const [a, b] = jobs(backend);
    await backend.invoke("import_cancel", { id: a?.id ?? "" });
    expect(jobs(backend).map((j) => j.id)).toEqual([b?.id]);
    expect(jobs(backend)[0]?.state).toEqual({ kind: "decoding" });
    tick(WHOLE * STEP);
    expect(backend.peek().history_recent).toHaveLength(1);
    expect(backend.peek().history_recent[0]?.file?.name).toBe("b.mp4");
    await backend.invoke("import_remove", { id: b?.id ?? "" });
    expect(jobs(backend)).toEqual([]);
    expect(backend.peek().history_recent).toHaveLength(1);
    // A job that is gone, and an id the bridge would not parse.
    await backend.invoke("import_remove", { id: b?.id ?? "" });
    await expect(backend.invoke("import_cancel", { id: "x" })).rejects.toThrow("UUID");
  });

  it("an import waits at its next segment while a dictation runs", async () => {
    const backend = keyed();
    await backend.invoke("import_add", { paths: ["/v/a.mp4"], asr: groq, refine: polish });
    tick(6 * STEP);
    expect(jobs(backend)[0]?.state).toMatchObject({ kind: "recognizing", done: 1 });
    await backend.invoke("dictation_start");
    tick(STEP);
    expect(jobs(backend)[0]).toMatchObject({
      paused: true,
      state: { kind: "recognizing", done: 1 },
    });
    tick(5 * STEP);
    expect(jobs(backend)[0]).toMatchObject({ paused: true, state: { done: 1 } });
    await backend.invoke("dictation_stop");
    const { extra_recording_ms } = backend.peek().settings;
    tick(extra_recording_ms + MOCK_ASR_MS + MOCK_REFINE_MS);
    expect(backend.peek().dictation.phase.phase).toBe("done");
    tick(STEP);
    expect(jobs(backend)[0]).toMatchObject({
      paused: false,
      state: { kind: "recognizing", done: 2 },
    });
    // The polish waits too.
    tick((SEGMENTS - 2 + 1) * STEP);
    expect(jobs(backend)[0]?.state).toEqual({ kind: "polishing", done: 1, total: SEGMENTS });
    tick(MOCK_DICTATION_DWELL_MS);
    await backend.invoke("dictation_start");
    tick(2 * STEP);
    expect(jobs(backend)[0]).toMatchObject({ paused: true, state: { kind: "polishing" } });
    await backend.invoke("dictation_cancel");
    tick(SEGMENTS * STEP);
    expect(jobs(backend)[0]?.state.kind).toBe("done");
  });

  it("a waiting job whose models can no longer run fails when its turn comes", async () => {
    const backend = keyed();
    await backend.invoke("import_add", { paths: ["/v/a.mp4", "/v/b.mp4"], asr: groq });
    await backend.invoke("provider_key_set", { provider: "groq", kind: "asr", value: null });
    tick(WHOLE * STEP);
    const [a, b] = jobs(backend);
    expect(a?.state.kind).toBe("done");
    // As the core: the key is gone, so the cloud provider can no longer be used (§31.4).
    expect(b?.state).toEqual({
      kind: "failed",
      failure: { code: "recognition", detail: MOCK_IMPORT_NO_KEY },
      resumable: false,
    });
  });

  it("an import that ends with the history turned off saves nothing", async () => {
    const backend = keyed();
    await backend.invoke("import_add", { paths: ["/v/a.mp4"], asr: groq });
    tick(5 * STEP);
    await backend.invoke("settings_set_history", { enabled: false, keep: 200 });
    tick(WHOLE * STEP);
    expect(jobs(backend)[0]?.state).toEqual({
      kind: "failed",
      failure: { code: "storage", detail: MOCK_IMPORT_HISTORY_OFF },
      resumable: false,
    });
    expect(backend.peek().history_recent).toEqual([]);
  });

  it("the open dialog picks files, a drop reaches the listeners, and an export keeps its text", async () => {
    const backend = keyed();
    expect(await backend.importPick("导入音频或视频", "音频和视频文件", "所有文件")).toEqual([
      ...MOCK_IMPORT_PICK,
    ]);
    backend.simulateImportPick([]);
    expect(await backend.importPick("t", "m", "a")).toEqual([]);
    expect(await backend.importPick("t", "m", "a")).toEqual([...MOCK_IMPORT_PICK]);
    expect(backend.importPicks[0]).toEqual({
      title: "导入音频或视频",
      media: "音频和视频文件",
      all: "所有文件",
    });
    const dropped: string[][] = [];
    const stop = backend.onFileDrop((paths) => dropped.push(paths));
    expect(backend.fileDropListeners()).toBe(1);
    backend.simulateFileDrop(["/v/a.mp4", "/v/notes.txt"]);
    stop();
    expect(backend.fileDropListeners()).toBe(0);
    backend.simulateFileDrop(["/v/b.mp4"]);
    expect(dropped).toEqual([["/v/a.mp4", "/v/notes.txt"]]);
    await backend.invoke("import_add", { paths: ["/v/a.mp4"], asr: groq, refine: polish });
    tick((6 + 2 * SEGMENTS) * STEP);
    const id = backend.peek().history_recent[0]?.id ?? "";
    await backend.historyExport(id, "srt", "a", "raw");
    await backend.historyExport(id, "txt", "a");
    expect(backend.exports).toEqual([
      { id, format: "srt", fileName: "a", subtitles: "raw" },
      { id, format: "txt", fileName: "a" },
    ]);
  });

  it("the queue it starts with only shows: 重试 runs none of it, 移除 takes a job out", async () => {
    const failed = {
      id: "0b0c3a52-6c1e-4b3e-9a51-2f3c4d5e6f70",
      name: "lecture.mkv",
      size: 1_000,
      paused: false,
      state: {
        kind: "failed",
        failure: { code: "corrupt", detail: "cut off" },
        resumable: false,
      },
    } as const;
    const backend = keyed({ imports: [failed] });
    expect(jobs(backend)).toEqual([failed]);
    await backend.invoke("import_retry", { id: failed.id });
    expect(jobs(backend)).toEqual([failed]);
    await backend.invoke("import_remove", { id: failed.id });
    expect(jobs(backend)).toEqual([]);
    backend.destroy();
  });
});

describe("local edits on the phone", () => {
  it("keeps pending changes private and out of search, then indexes only a committed version", async () => {
    const entry = sampleHistory(1_795_000_000_000)[0];
    if (!entry) throw new Error("no fixture");
    const id = entry.id;
    const backend = new MockBackend({ role: "phone", history: [entry] });
    const query = { query: "B801", limit: 20 };
    const change = { kind: "save", text: "B801\n北区", source: "result" } as const;
    expect(await backend.historyEdits([id])).toEqual({});
    await expect(
      backend.historyEdit({ id, expected: null, change: { ...change, text: " " } }),
    ).rejects.toThrow("history_edit_invalid");
    await expect(
      backend.historyEdit({ id, expected: null, change: { ...change, text: "a\0b" } }),
    ).rejects.toThrow("history_edit_invalid");
    const draft = await backend.historyEdit({
      id,
      expected: null,
      change: { ...change, kind: "draft" },
    });
    expect((await backend.historyQuery(query)).matching).toBe(0);
    await expect(backend.historyEdit({ id, expected: null, change })).rejects.toThrow(
      "history_edit_conflict",
    );
    const dropped = await backend.historyEdit({
      id,
      expected: draft.revision,
      change: { kind: "discard" },
    });
    expect(dropped.draft).toBeNull();
    const saved = await backend.historyEdit({ id, expected: dropped.revision, change });
    expect((await backend.historyQuery(query)).matching).toBe(1);
    expect((await backend.historyEdits([id]))[id]).toEqual(saved);
    expect(await backend.historyEntry(id)).toEqual(entry);
    const removed = await backend.historyEdit({
      id,
      expected: saved.revision,
      change: { kind: "remove" },
    });
    expect((await backend.historyQuery(query)).matching).toBe(0);
    await backend.invoke("settings_set_history", { enabled: false, keep: 500 });
    await expect(backend.historyEdit({ id, expected: removed.revision, change })).rejects.toThrow(
      "history_edit_disabled",
    );
    await backend.invoke("history_delete", { id });
    expect(await backend.historyEdits([id])).toEqual({});
    await expect(backend.historyEdit({ id, expected: null, change })).rejects.toThrow(
      "history_edit_gone",
    );
  });
});

it("keeps login registration and closing preferences independent and confirms launcher-only recovery", async () => {
  const launcher = new MockBackend({
    startup: { background: false, recovery: "launcher", launcher_confirmed: false, login: "off" },
  });
  const close = { kind: "close", background: true, confirm: false } as const;
  const login = { kind: "login", enabled: true, hidden: true, confirm: false } as const;
  await expect(launcher.desktopStartup(close)).rejects.toThrow("startup_confirm");
  await expect(launcher.desktopStartup(login)).rejects.toThrow("startup_confirm");
  expect(await launcher.desktopStartup({ ...close, confirm: true })).toMatchObject({
    launcher_confirmed: true,
    background: true,
    login: "off",
  });
  expect(await launcher.desktopStartup(login)).toMatchObject({ login: "hidden" });
  expect(await launcher.desktopStartup({ ...close, background: false })).toMatchObject({
    login: "hidden",
    background: false,
  });
  expect(await launcher.desktopStartup({ ...login, hidden: false })).toMatchObject({
    login: "visible",
  });
  expect(await launcher.desktopStartup({ ...login, enabled: false })).toMatchObject({
    login: "off",
  });
  expect(await launcher.desktopStartup({ kind: "quit" })).toBeNull();
  expect(await new MockBackend({ role: "phone" }).desktopStartup()).toBeNull();
  for (const state of ["conflict", "unavailable", "off"] as const) {
    const backend = new MockBackend({
      startup: { background: false, recovery: "none", launcher_confirmed: false, login: state },
    });
    await expect(backend.desktopStartup(login)).rejects.toThrow("startup_registration");
    expect((await backend.desktopStartup())?.login).toBe(state);
  }
});
