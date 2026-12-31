#![allow(clippy::unwrap_used, clippy::expect_used)]
//! IPC contract fixtures shared with the TypeScript side.
//!
//! The Rust types (`UiState`, `UiEvent`, `UiCommand`) are the source of truth for the wire format.
//! This test serializes representative values with serde and compares them byte-for-byte with the
//! JSON checked in under `packages/shared/src/fixtures/ipc/`; `ipc-contract.test.ts` parses the
//! same files with the zod schemas and replays the command entries through `TauriBackend`.
//!
//! Regenerate after an intentional contract change:
//! `UPDATE_IPC_FIXTURES=1 cargo test -p voltip-tauri-bridge --test contract`.

use std::path::{Path, PathBuf};

use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use voltip_core::audio_cache::{AudioCacheView, KeptFormat, KeptRecording, KeptStatus};
use voltip_core::backup::auto::{AutoBackupFailure, AutoBackupFile, AutoBackupView, AutoKind};
use voltip_core::connectivity::{ConnectivityReport, ConnectivityStatus, PeerCheck, ProbeResult, RelayCheck};
use voltip_core::dictation::{ClipboardCode, FailureCode, InsertCheck, ProcessingStage, Via};
use voltip_core::history::process::ProcessState;
use voltip_core::history::{CorrectedText, CorrectionVia, ImportedFile, ProcessedText};
use voltip_core::home::{HomeAnswer, HomeAnswerKind, HomeFailure, HomeProbeFailure, HomeProbeOutcome, HomeTarget};
use voltip_core::import::{ImportFailure, ImportJob, ImportState, ImportsView};
use voltip_core::mcp::{HistoryRange, McpAction, McpActivity, McpClient, McpRead, McpSettings, McpStatus, McpWrite};
use voltip_core::model_terms::{ModelTerms, ModelTermsView};
use voltip_core::models_location::{ModelsLocationView, ModelsMove, ModelsMoveOutcome};
use voltip_core::paste::{CopyReason, PasteFailure, PasteOutcome};
use voltip_core::phone::{PhoneTakeFailure, PhoneTakeState, PhoneTakeView};
use voltip_core::phone::{PhoneTextSource, SentText, SentTextFailure, SentTextState};
use voltip_core::presets::{BuiltinPreset, CustomPreset, PresetDraft, PresetId, PresetRef, PresetTryOutcome};
use voltip_core::prompts::{PromptStats, PromptsView, StarMoment, WhatsNewDue};
use voltip_core::trial::{TrialFailure, TrialResult, TrialView};
use voltip_core::ui::{
    ClosingReminder, GpuDevice, HardwareStatus, HomeStatus, HotkeyCapabilities, HotkeyStatus, NetworkStatus, RefineClosing, RefineNotice, RefineRetired,
    ServePhase, ServeStatus, UiEvent, UiState, UpdateStatus,
};
use voltip_core::vocabulary::{BatchUndoOutcome, SuggestionPick};
use voltip_core::{
    Activation, AppRef, BuiltIn, BuiltinScene, CAPABILITY_OFFLINE, CAPABILITY_STREAMING, CAPABILITY_WHOLE_TAKE_ONLY, CapturedKeys, ChineseScript,
    ClipboardAfter, ContextSharing, DeviceConnection, DeviceView, DictationPhase, DictationStatus, DictionaryDraft, DictionaryEntry, EditRecord,
    EngineSettings, EngineStatus, EntrySource, FallbackModel, FallbackSettings, HistoryEntry, HistoryHits, HistoryPage, HistoryQuery, HistoryStats,
    HistoryStatsBucket, HomeSettings, ImportMode, InjectMode, LiveSource, LiveText, LocalDevice, Locale, ModelFileView, ModelInstallState, ModelPackageView,
    ModelState, Outcome, OutputMode, PackageProblem, ProbeFailure, ProbeOutcome, ProbeReport, ProviderId, ProviderSettings, RefineFailure, RelaySource,
    RelayStatus, ReplacementRule, ResolvedEngines, RuleDraft, RuleKind, Scene, SceneDraft, SceneMatch, SceneOverrides, SceneRef, Segment, ServiceKind,
    Settings, SoloKey, SoloLoss, SwitchRefusal, SwitchedWindow, SystemThemePair, TakeContext, TakeKind, ThemeId, UserSecrets, VocabularyHit, VocabularyHits,
};
use voltip_core::{EntryOrigin, FailureKind, LearnNotice, LearnOutcome, NoticeAccepted, OriginKind, RelayFailure};
use voltip_core::{OverlayColor, OverlayLayout, OverlaySize, OverlayStyle, OverlaySurface, OverlayText, OverlayWave, SoloCombo};
use voltip_crypto::{PublicKey, SafetyCode};
use voltip_identity::{DeviceIdentityPublic, TrustedDevice};
use voltip_pairing::{FailureReason, PairingState, Snapshot};
use voltip_protocol::relay::RelayErrorCode;
use voltip_protocol::{DeviceId, DeviceInfo, Platform, SessionId};
use voltip_tauri_bridge::UiCommand;
use voltip_transport::ConnectionState;

const UPDATE_ENV: &str = "UPDATE_IPC_FIXTURES";
const STATE_FILE: &str = "state.json";
const EVENTS_FILE: &str = "events.json";
const COMMANDS_FILE: &str = "commands.json";
const BUILTIN_SCENES_FILE: &str = "scenes-builtin.json";
/// The answers of the history queries (docs/dictation.md §4.4).
const HISTORY_QUERIES_FILE: &str = "history-queries.json";
/// The drafts and answers of `vocabulary_backtest` (docs/dictation.md §16.9).
const VOCABULARY_BACKTEST_FILE: &str = "vocabulary-backtest.json";
/// The answers of the dictionary's learning suggestions and the rules page's hints
/// (docs/dictation.md §16.10).
const VOCABULARY_SUGGESTIONS_FILE: &str = "vocabulary-suggestions.json";
/// The commands that connect an AI tool to the MCP service (docs/dictation.md §25), as the core
/// copies them; `packages/shared/src/mcp.ts` shows the same with a placeholder.
const MCP_SETUP_FILE: &str = "mcp-setup.json";
/// The history page's token diff (`refine.ts` `diffSegments`) as the MCP service's correction
/// summary computes it in Rust (docs/dictation.md §25).
const DIFF_FILE: &str = "diff.json";

/// A spoken question and its answer, in the Markdown the pill shows (docs/dictation.md §39.3).
const ASK_QUESTION: &str = "听写和语音编辑有什么区别";
const ASK_ANSWER: &str = "- **听写**：把说的话写进应用。\n- **语音编辑**：按口头要求改写选中的文字。";
const DESKTOP_KEY: PublicKey = PublicKey([0x11; 32]);
const PHONE_KEY: PublicKey = PublicKey([0x22; 32]);
const TABLET_KEY: PublicKey = PublicKey([0x33; 32]);
const DESKTOP_DEVICE_ID: &str = "0f3f1a1e-8d4b-4c8e-9f7a-1c2d3e4f5a6b";
const PHONE_DEVICE_ID: &str = "7a6b5c4d-3e2f-4a1b-8c9d-0e1f2a3b4c5d";
const TABLET_DEVICE_ID: &str = "c0ffee00-1234-4abc-9def-0123456789ab";
const SESSION_ID: &str = "5eed5eed-0000-4000-8000-00000000c0de";
const RELAY_URL: &str = "wss://relay.example.test/ws";
const TRUSTED_AT: u64 = 1_758_700_000;
const LAST_SEEN: u64 = 1_758_700_600;
const EXPIRES_AT: u64 = 1_758_700_120;
const REMAINING_SECS: u64 = 87;
const RELAY_ATTEMPTS: u32 = 2;
const HISTORY_ID: &str = "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
const HISTORY_ID_2: &str = "1c2d3e4f-5a6b-4c8e-9f7a-0f3f1a1e8d4b";
/// Kept recordings (docs/dictation.md §26).
const RECORDING_ID: &str = "4a7c2e10-6b1d-4f3a-9c8e-5d2b7a1f0e93";
const RECORDING_ID_2: &str = "8e3f1b2a-0c4d-4e5f-a6b7-c8d9e0f1a2b3";
const RECORDING_ID_3: &str = "d1e2f3a4-b5c6-4d7e-8f9a-0b1c2d3e4f5a";
const RECORDING_ID_4: &str = "2f4e6d8c-0a1b-4c3d-9e5f-7a8b9c0d1e2f";
const AT_MS: u64 = 1_758_700_600_000;
const RAW_TEXT: &str = "把 fetchUser 改成 async 然后加上错误处理";
const REFINED_TEXT: &str = "把 fetchUser 改成 async，然后加上错误处理。";
const ASR_MODEL: &str = "Qwen/Qwen3-ASR-1.7B";
const REFINE_MODEL: &str = "qwen/qwen3.8-27b";
const QWEN_ID: &str = "qwen3-asr-0.6b";
/// The model under terms (docs/dictation.md §10.10).
const MEDASR_ID: &str = "medasr";
const MEDASR_BYTES: u64 = 127_712_448;
const SENSE_VOICE_ID: &str = "sense-voice-small";
const PARAFORMER_ID: &str = "paraformer-zh";
const STREAMING_ID: &str = "zipformer-stream-zh-en";
const QWEN_BYTES: u64 = 690_417_824;
const SENSE_VOICE_BYTES: u64 = 239_549_735;
const PARAFORMER_BYTES: u64 = 227_405_559;
const STREAMING_BYTES: u64 = 169_347_218;
/// The sherpa-onnx release package the streaming model comes in (docs/dictation.md §29.12).
const STREAMING_PACKAGE: &str = "sherpa-onnx-x-asr-480ms-streaming-zipformer-transducer-zh-en-punct-int8-2026-06-05";
const LIVE_COMMITTED: &str = "把 fetchUser 改成 async，";
const LIVE_CURRENT: &str = "然后加上错误";
const MODELS_DIR: &str = "C:\\Users\\me\\AppData\\Roaming\\dev.voltip.desktop\\models";
const DICT_ID: &str = "3b241101-e2bb-4255-8caf-4136c566a962";
const DICT_ID_2: &str = "6f1c2d3e-4a5b-4c6d-8e7f-9a0b1c2d3e4f";
const RULE_ID: &str = "8d7e6f5a-4b3c-4d2e-9f1a-0b9c8d7e6f5a";
const RULE_ID_2: &str = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
const HISTORY_ID_3: &str = "2d3e4f5a-6b7c-4d8e-9f0a-1b2c3d4e5f6a";
const HISTORY_ID_4: &str = "6a0c1f5e-2b7d-4c3a-9e8f-0d1c2b3a4f56";
/// An imported file's entry, and the jobs of the import queue (docs/dictation.md §31).
const HISTORY_ID_5: &str = "f1e2d3c4-b5a6-4978-8a6b-5c4d3e2f1a0b";
const IMPORT_IDS: [&str; 13] = [
    "a0000000-0000-4000-8000-000000000001",
    "a0000000-0000-4000-8000-000000000002",
    "a0000000-0000-4000-8000-000000000003",
    "a0000000-0000-4000-8000-000000000004",
    "a0000000-0000-4000-8000-000000000005",
    "a0000000-0000-4000-8000-000000000006",
    "a0000000-0000-4000-8000-000000000007",
    "a0000000-0000-4000-8000-000000000008",
    "a0000000-0000-4000-8000-000000000009",
    "a0000000-0000-4000-8000-00000000000a",
    "a0000000-0000-4000-8000-00000000000b",
    "a0000000-0000-4000-8000-00000000000c",
    "a0000000-0000-4000-8000-00000000000d",
];
/// A voice edit (docs/dictation.md §19): the selection, the spoken instruction, the rewrite.
const EDIT_SELECTION: &str = "大家好，会议改到周四十点哈";
const EDIT_INSTRUCTION: &str = "改得更正式";
const EDIT_REWRITE: &str = "各位同事：会议改至周四上午十点。";
const SELECTED_TEXT: &str = "Ship it once the test is fixed.";
const SELECTED_TRANSLATED: &str = "修好测试后再发布。";
/// A home take (docs/dictation.md §36): the user's Home Assistant at a placeholder address on the
/// local network, an Assist pipeline's id, and a command as the recogniser heard it and as the
/// dictionary corrected it.
const HOME_URL: &str = "http://192.168.1.20:8123";
const HOME_PIPELINE: &str = "01jdg7xw5q2m9v4k8t3r6n1c0z";
const HOME_HEARD: &str = "打开客厅等";
const HOME_COMMAND: &str = "打开客厅灯";
/// The Home Assistant token: a command carries it on its way to the keychain, and nothing else.
const HOME_TOKEN: &str = "example-home-assistant-token";
const SCENE_ID: &str = "5c0ffee0-1a2b-4c3d-8e4f-5a6b7c8d9e0f";
const SCENE_ID_2: &str = "e0e1e2e3-e4e5-4e6e-8e7e-8e9eaebecede";
const SCENE_ID_3: &str = "b0117e1e-5ce0-4e5e-8a1e-000000000003";
const PRESET_ID: &str = "7e57ab1e-0b0e-4c0d-9e5e-7e57ab1e0b0e";
/// docs/dictation.md §25: an entry and a rule an AI tool wrote, and two lines of the activity.
const DICT_ID_3: &str = "4d0c7a1e-5b6c-4d7e-8f90-a1b2c3d4e5f6";
const RULE_ID_3: &str = "b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e";
const MCP_ACTIVITY_ID: &str = "c3d4e5f6-a7b8-4c9d-8e0f-2a3b4c5d6e7f";
const MCP_ACTIVITY_ID_2: &str = "d4e5f6a7-b8c9-4d0e-9f1a-3b4c5d6e7f80";
const MCP_ACTIVITY_ID_3: &str = "e5f6a7b8-c9d0-4e1f-8a2b-4c5d6e7f8091";

fn fixtures_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../packages/shared/src/fixtures/ipc")
}

fn uuid<T: DeserializeOwned>(text: &str) -> T {
    serde_json::from_value(Value::String(text.to_owned())).unwrap()
}

/// A self-check from the phone: the relay answers, the computer is online with an encrypted round
/// trip, the tablet is offline.
fn connectivity_report() -> ConnectivityReport {
    ConnectivityReport {
        checked_at: AT_MS,
        relay: RelayCheck { configured: true, result: Some(ProbeResult::Ok { ms: 48 }) },
        peers: vec![
            PeerCheck { public_key: DESKTOP_KEY.to_hex(), name: "Surface-Laptop".into(), online: true, rtt_ms: Some(61) },
            PeerCheck { public_key: TABLET_KEY.to_hex(), name: "iPad".into(), online: false, rtt_ms: None },
        ],
    }
}

/// A self-check whose relay probe did not get through, one way after the other.
fn failed_connectivity_reports() -> Vec<ConnectivityReport> {
    [ProbeResult::Timeout, ProbeResult::Refused, ProbeResult::Failed { reason: "tls handshake eof".into(), kind: FailureKind::Tls }]
        .into_iter()
        .map(|result| ConnectivityReport { checked_at: AT_MS, relay: RelayCheck { configured: true, result: Some(result) }, peers: Vec::new() })
        .chain([ConnectivityReport { checked_at: AT_MS, relay: RelayCheck { configured: false, result: None }, peers: Vec::new() }])
        .collect()
}

/// What the hotkey can do in a session: `global` registers, `everywhere` fires over any window.
fn capabilities(global: bool, everywhere: bool) -> HotkeyCapabilities {
    HotkeyCapabilities {
        global,
        everywhere,
        hold: global,
        toggle_command: "voltip-desktop --toggle".into(),
        edit_toggle_command: "voltip-desktop --edit-toggle".into(),
        home_toggle_command: "voltip-desktop --home-toggle".into(),
        translate_toggle_command: "voltip-desktop --translate-toggle".into(),
        ask_toggle_command: "voltip-desktop --ask-toggle".into(),
        translate_selection_command: "voltip-desktop --translate-selection".into(),
        // A registering session watches lone keys too (docs/dictation.md §13.1); pure Wayland none.
        solo_keys: if global {
            vec![
                SoloKey::RightCtrl,
                SoloKey::RightAlt,
                SoloKey::RightShift,
                SoloKey::RightMeta,
                SoloKey::MouseMiddle,
                SoloKey::MouseBack,
                SoloKey::MouseForward,
            ]
        } else {
            Vec::new()
        },
        // docs/dictation.md §39.4: a keyboard hook sees the second keys, an X11 poll does not.
        solo_combos: if everywhere { SoloCombo::ALL.to_vec() } else { Vec::new() },
        altgr: global && !everywhere,
    }
}

/// The hotkey status while the recorder listens (docs/dictation.md §39.9).
fn recorded(captured: Option<CapturedKeys>) -> UiEvent {
    UiEvent::Hotkey(Box::new(HotkeyStatus {
        capturing: true,
        capture_hook: true,
        captured,
        backend: "global-shortcut · Windows · RegisterHotKey".into(),
        capabilities: capabilities(true, true),
        ..HotkeyStatus::default()
    }))
}

fn desktop_identity() -> DeviceIdentityPublic {
    DeviceIdentityPublic {
        device_id: uuid::<DeviceId>(DESKTOP_DEVICE_ID),
        name: "Surface-Laptop".into(),
        platform: Platform::Windows,
        public_key: DESKTOP_KEY,
        fingerprint: DESKTOP_KEY.fingerprint(),
    }
}

fn phone_device() -> TrustedDevice {
    TrustedDevice {
        device_id: uuid::<DeviceId>(PHONE_DEVICE_ID),
        name: "Pixel 10".into(),
        platform: Platform::Android,
        public_key: PHONE_KEY,
        fingerprint: PHONE_KEY.fingerprint(),
        trusted_at: TRUSTED_AT,
        last_seen: Some(LAST_SEEN),
        sync: true,
        sync_gen: 3,
    }
}

fn tablet_device() -> TrustedDevice {
    TrustedDevice {
        device_id: uuid::<DeviceId>(TABLET_DEVICE_ID),
        name: "iPad".into(),
        platform: Platform::Ios,
        public_key: TABLET_KEY,
        fingerprint: TABLET_KEY.fingerprint(),
        trusted_at: TRUSTED_AT,
        last_seen: None,
        sync: false,
        sync_gen: 1,
    }
}

fn safety_code() -> SafetyCode {
    SafetyCode { words: ["amber".into(), "canyon".into(), "lantern".into(), "orbit".into()], fingerprint: PHONE_KEY.fingerprint() }
}

fn idle_snapshot() -> Snapshot {
    Snapshot {
        state: PairingState::Idle,
        session_id: None,
        code: None,
        ticket_uri: None,
        expires_at: None,
        remaining_secs: None,
        safety_code: None,
        peer: None,
        local_confirmed: false,
        peer_confirmed: false,
        scanned: false,
    }
}

/// The computer after the phone proved it scanned the QR code: it confirmed by itself and waits
/// for the phone's user (docs/pairing.md 「扫码配对只在手机上确认」).
fn verification_snapshot() -> Snapshot {
    Snapshot {
        state: PairingState::AwaitingVerification,
        session_id: Some(uuid::<SessionId>(SESSION_ID)),
        code: Some("483 921".into()),
        ticket_uri: Some("voltip://pair?v=1&t=QUJDREVGR0g".into()),
        expires_at: Some(EXPIRES_AT),
        remaining_secs: Some(REMAINING_SECS),
        safety_code: Some(safety_code()),
        peer: Some(DeviceInfo { device_id: uuid::<DeviceId>(PHONE_DEVICE_ID), name: "Pixel 10".into(), platform: Platform::Android }),
        local_confirmed: true,
        peer_confirmed: false,
        scanned: true,
    }
}

/// The build's own service in these samples. Its host must never appear in any fixture: the
/// status reports no host for it (`regression_no_fixture_names_the_builtin_host`).
const BUILT: BuiltIn = BuiltIn {
    asr_url: Some("https://asr.builtin-host.test"),
    asr_token: Some("builtin-token"),
    asr_model: ASR_MODEL,
    refine_url: Some("https://llm.builtin-host.test/v1"),
    refine_api_key: Some("builtin-key"),
    refine_model: REFINE_MODEL,
    // The status says where the live preview comes from (docs/dictation.md §11.8).
    asr_live_preview: true,
};

/// Recognition on the built-in service, clean-up on Groq with a chosen model, a custom endpoint
/// configured but not in use.
fn engine_settings() -> EngineSettings {
    EngineSettings {
        asr_provider: ProviderId::Builtin,
        llm_provider: ProviderId::Groq,
        refine_enabled: true,
        // docs/dictation.md §21: a custom preset, so the sample shows the UUID form.
        refine_preset: PresetId::Custom(uuid(PRESET_ID)),
        providers: [
            (ProviderId::Groq, ProviderSettings { llm_model: Some("openai/gpt-oss-20b".into()), ..Default::default() }),
            (
                ProviderId::Custom,
                ProviderSettings {
                    asr_url: Some("https://asr.example.test".into()),
                    asr_model: Some(ASR_MODEL.into()),
                    // docs/dictation.md §3.7: the custom clean-up on the Responses interface.
                    llm_url: Some("http://127.0.0.1:8787/v1".into()),
                    llm_model: Some("claude-opus-5-5".into()),
                    llm_api: Some(voltip_core::LlmApi::Responses),
                    llm_reasoning: Some(voltip_core::ReasoningEffort::High),
                    chat_options: vec![voltip_core::ChatOptions {
                        base_url: "https://example.test/v1".to_owned(),
                        model: "example-model".to_owned(),
                        thinking: Some(voltip_core::ChatThinking::Off),
                        max_tokens: Some(8192),
                    }],
                },
            ),
        ]
        .into(),
        local_model: None,
        local_device: LocalDevice::Auto,
        local_gpu: None,
        local_threads: None,
        language: Some("zh".into()),
        // docs/dictation.md §11.10: both switches on, so the built-in service's words come first.
        provider_preview: true,
        local_preview: true,
        output_mode: OutputMode::WholeTake,
        vad_trim: false,
        chinese_script: ChineseScript::Simplified,
        // docs/dictation.md §21.7: every take written in English, whatever was spoken.
        output_language: Some("en".into()),
        inject: InjectMode::Paste,
        // docs/dictation.md §14.3: the text stays on the clipboard, and a switched window still
        // gets the paste (the sample shows both non-default values).
        clipboard_after: ClipboardAfter::Keep,
        switched_window: SwitchedWindow::PasteHere,
        // docs/dictation.md §28: both switches off, away from their defaults, so the sample shows them.
        insert_check: false,
        result_cards_stay: false,
        // docs/dictation.md §35.10: the experiment on, so the sample shows it (written only when on).
        follow_edits: true,
        done_dwell_ms: 500,
        // docs/dictation.md §3.5: a ready fallback model for the recognition (and the selected one,
        // listed again: skipped), one without its key for the clean-up. §3.14: the recognition also
        // moves on for failures, to a model of this device too (one installed, one downloading).
        asr_fallback: FallbackSettings {
            enabled: true,
            on_outage: true,
            models: vec![
                FallbackModel { provider: ProviderId::Custom, model: "qwen3-asr-flash".into() },
                FallbackModel { provider: ProviderId::Builtin, model: String::new() },
                FallbackModel { provider: ProviderId::Local, model: QWEN_ID.into() },
                FallbackModel { provider: ProviderId::Local, model: PARAFORMER_ID.into() },
            ],
        },
        llm_fallback: FallbackSettings {
            enabled: true,
            on_outage: false,
            models: vec![FallbackModel { provider: ProviderId::Openai, model: "gpt-6-luna".into() }],
        },
    }
}

fn user_keys() -> UserSecrets {
    let mut keys = UserSecrets::default();
    keys.set(ProviderId::Groq, ServiceKind::Llm, Some("gsk_example_not_a_real_key".into()));
    keys
}

fn settings() -> Settings {
    Settings {
        history: voltip_core::HistorySettings { enabled: true, keep: 200 },
        overlay: voltip_core::OverlayPlacement::Top,
        // Where the pill was dragged (docs/dictation.md §38).
        overlay_position: Some(voltip_core::OverlayPosition { monitor: Some(r"\\.\DISPLAY2".into()), x: 2_500, y: 9_000 }),
        // docs/frontend.md §1: one of the later themes, and following the system between a pair away
        // from the default.
        theme: ThemeId::Dawn,
        follow_system_theme: true,
        system_theme_pair: SystemThemePair::Mint,
        relay_url: Some(RELAY_URL.into()),
        engines: engine_settings(),
        locale: Locale::ZhCn,
        auto_update: true,
        activation: Activation::HoldOrToggle,
        hold_threshold_ms: 300,
        extra_recording_ms: 150,
        // docs/dictation.md §18.5: both switches away from their defaults, so the sample shows each.
        context_sharing: ContextSharing { app_name: false, window_title: true },
        // docs/dictation.md §13.1: a lone-key trigger next to the chord.
        solo_key: Some(SoloKey::RightCtrl),
        // docs/dictation.md §28: a 复制上一条结果 chord, unassigned by default.
        copy_last_hotkey: Some("Ctrl+Shift+V".into()),
        // docs/pairing.md 「常开配对」: on, away from its default.
        pairing_always_on: true,
        microphone: Some("wasapi:{0.0.1.00000000}.{c2}".into()),
        // docs/dictation.md §22: the microphone and the computer's sound, an hour at most, with the
        // echo cancellation (§22.6) and the ready cue (§30.3) away from their defaults.
        recording: voltip_core::RecordingSettings {
            source: voltip_core::RecordingSource::Mixed,
            output_device: Some("wasapi:{0.0.0.00000000}.{a1}".into()),
            max_minutes: 60,
            echo_cancel: false,
            ready_sound: voltip_core::ReadySound::Silent,
        },
        // docs/dictation.md §23.6: the local speech service on, with a preset and a scene.
        serve: voltip_core::ServeSettings {
            enabled: true,
            port: 47840,
            preset: Some(voltip_core::PresetId::Builtin(voltip_core::BuiltinPreset::Prompt)),
            scene: Some(uuid(SCENE_ID)),
        },
        // docs/dictation.md §24: a manual proxy that signs in, with hosts that go direct.
        proxy: voltip_core::ProxySettings {
            mode: voltip_core::ProxyMode::Manual,
            server: Some("http://proxy.example.com:3128".into()),
            username: Some("alice".into()),
            no_proxy: "corp.example.com,10.0.0.0/8".into(),
        },
        // docs/dictation.md §25: the MCP service on, sharing the full history of the last seven days.
        mcp: McpSettings { enabled: true, port: 47841, read: McpRead::Full, history_range: HistoryRange::Last7Days, write: McpWrite::Dictionary },
        // docs/dictation.md §20.11: the phone's talk button tapped, away from holding.
        phone_talk: voltip_core::PhoneTalkMode::Tap,
        // docs/dictation.md §26: the recording cache keeps more, in more space, than by default.
        audio_cache: voltip_core::AudioCacheSettings { enabled: true, keep: 50, max_mb: 500 },
        // docs/dictation.md §4.6.1: no weekly backup, and a folder of the user's.
        backup: voltip_core::BackupSettings { weekly: false, folder: Some("D:\\同步盘\\Voltip 备份".into()) },
        // docs/dictation.md §36: a home chord, unassigned by default, and the user's Home Assistant
        // on the local network with an Assist pipeline. The token is in the keychain, never here.
        home_hotkey: Some("Ctrl+Alt+H".into()),
        home: HomeSettings { url: Some(HOME_URL.into()), pipeline: Some(HOME_PIPELINE.into()) },
        // docs/dictation.md §39.4: a second key for the translation and for the question, and a chord
        // of the question's own; §39.2: three target languages, the last one in use.
        translate_combo: Some(SoloCombo::RightShift),
        ask_combo: Some(SoloCombo::Space),
        ask_hotkey: Some("Ctrl+Alt+Q".into()),
        // §39.11: and both for the translation of a selection.
        translate_selection_combo: Some(SoloCombo::Period),
        translate_selection_hotkey: Some("Ctrl+Alt+U".into()),
        translate_targets: vec!["en".into(), "zh".into(), "ja".into()],
        translate_target: "ja".into(),
        // docs/dictation.md §39.6: a pill of the user's own look.
        overlay_style: OverlayStyle {
            layout: OverlayLayout::Minimal,
            wave: OverlayWave::Prism,
            color: OverlayColor::parse("#0a84ff").unwrap(),
            surface: OverlaySurface::Ink,
            size: OverlaySize::Small,
            text: OverlayText::Line,
        },
        ..Settings::default()
    }
}

/// When the steps of a home take happened (docs/dictation.md §36): recognition, then the wait for
/// Home Assistant's answer; nothing polished, nothing pasted.
fn home_timing() -> voltip_core::dictation::TakeTiming {
    voltip_core::dictation::TakeTiming {
        pressed_at: AT_MS - 4_000,
        device_open_ms: Some(35),
        first_audio_ms: Some(180),
        first_text_ms: None,
        released_ms: Some(1_620),
        tail_ms: 0,
        asr_ms: 410,
        refine_ms: None,
        insert_ms: 0,
        home_ms: Some(420),
        done_ms: 2_450,
    }
}

/// Something a home command acted on, as Home Assistant names it.
fn home_target(name: &str, kind: &str, id: Option<&str>) -> HomeTarget {
    HomeTarget { name: name.into(), kind: kind.into(), id: id.map(str::to_owned) }
}

/// A home take's status (docs/dictation.md §36): no foreground application, no scene, no preset.
fn home_status(phase: DictationPhase, session: u64) -> DictationStatus {
    DictationStatus {
        phase,
        session,
        context: None,
        kind: TakeKind::Home,
        remote: None,
        preset: None,
        source: None,
        segments: None,
        recording: None,
        retake: false,
        has_selection: false,
        undecided: false,
    }
}

/// A home take's answer (docs/dictation.md §36) to `text` (heard as `raw_text`).
fn answered(text: &str, raw_text: &str, answer: HomeAnswer, timing: Option<voltip_core::dictation::TakeTiming>) -> DictationPhase {
    DictationPhase::Answered {
        text: text.into(),
        raw_text: raw_text.into(),
        duration_ms: 1_620,
        asr_ms: 410,
        answer: Box::new(answer),
        timing: timing.map(Box::new),
    }
}

/// Every reason 测试连接 fails for (docs/dictation.md §36), so the TypeScript enum is checked
/// against all the Rust names. A new reason fails to compile in the `match` below: add it to the
/// list as well.
fn home_probe_failures() -> Vec<HomeProbeFailure> {
    use HomeProbeFailure as R;
    let reasons = vec![
        R::Unsupported,
        R::UrlMissing,
        R::InvalidUrl,
        R::PlainHttp,
        R::InvalidPipeline,
        R::TokenMissing,
        R::InvalidToken,
        R::Unreachable,
        R::Timeout,
        R::Tls,
        R::NotHomeAssistant,
        R::Auth,
        R::PipelineNotFound,
        R::Protocol,
    ];
    for reason in &reasons {
        match reason {
            R::Unsupported
            | R::UrlMissing
            | R::InvalidUrl
            | R::PlainHttp
            | R::InvalidPipeline
            | R::TokenMissing
            | R::InvalidToken
            | R::Unreachable
            | R::Timeout
            | R::Tls
            | R::NotHomeAssistant
            | R::Auth
            | R::PipelineNotFound
            | R::Protocol => {}
        }
    }
    reasons
}

/// The home take on the wire (docs/dictation.md §36): the home chord unassigned and no Home
/// Assistant set up; the token and the name sync, with every kind of failure; 测试连接's answers,
/// with every reason; and a home take in every phase the pill discriminates on — listening,
/// waiting for Home Assistant, and its answers: done, a question answered, not handled, done in
/// part, a question back, a kind this build does not know — with the two failures.
fn home_events() -> Vec<UiEvent> {
    let mut events = vec![
        UiEvent::Settings(Box::new(Settings {
            home_hotkey: None,
            home: HomeSettings::default(),
            // docs/dictation.md §39.4, §39.6: no second keys, and the pill as it comes.
            translate_combo: None,
            ask_combo: None,
            ask_hotkey: None,
            translate_selection_combo: None,
            translate_selection_hotkey: None,
            overlay_style: OverlayStyle::default(),
            ..settings()
        })),
        UiEvent::Home(HomeStatus { token_saved: true, names_count: 42, synced_at_ms: Some(AT_MS), error: None }),
        UiEvent::Home(HomeStatus::default()),
    ];
    events.extend(HomeFailure::ALL.map(|error| UiEvent::Home(HomeStatus { error: Some(error), ..HomeStatus::default() })));
    events.extend([
        UiEvent::HomeProbe(HomeProbeOutcome::Ok { version: Some("2026.11.3".into()), latency_ms: 86 }),
        UiEvent::HomeProbe(HomeProbeOutcome::Ok { version: None, latency_ms: 40 }),
        UiEvent::HomeProbe(HomeProbeOutcome::Failed { reason: HomeProbeFailure::Auth, detail: Some("auth_invalid".into()) }),
    ]);
    events.extend(home_probe_failures().into_iter().map(|reason| UiEvent::HomeProbe(HomeProbeOutcome::refused(reason))));
    let done = HomeAnswer {
        kind: HomeAnswerKind::ActionDone,
        speech: Some("已打开客厅的灯".into()),
        success: vec![
            home_target("客厅", "area", Some("living_room")),
            home_target("吸顶灯", "entity", Some("light.living_room")),
            home_target("灯带", "entity", Some("light.living_room_strip")),
        ],
        failed: Vec::new(),
        continue_conversation: false,
    };
    let answer = |kind: HomeAnswerKind, speech: &str| HomeAnswer {
        kind,
        speech: Some(speech.into()),
        success: Vec::new(),
        failed: Vec::new(),
        continue_conversation: false,
    };
    events.extend([
        UiEvent::Dictation(home_status(
            DictationPhase::Listening {
                started_at: AT_MS + 200,
                ready: true,
                // A home take is a whole take: its live text is a preview.
                live: Some(LiveText { committed: Vec::new(), current: HOME_HEARD.into(), streaming: false, ..live_text() }),
                locked: false,
            },
            30,
        )),
        UiEvent::Dictation(home_status(
            DictationPhase::Processing {
                stage: ProcessingStage::Commanding,
                started_at: AT_MS + 1_620,
                stage_started_at: AT_MS + 2_030,
                preview: Some(HOME_HEARD.into()),
            },
            30,
        )),
        UiEvent::Dictation(home_status(answered(HOME_COMMAND, HOME_HEARD, done, Some(home_timing())), 30)),
        UiEvent::Dictation(home_status(answered("客厅温度是多少", "客厅温度是多少", answer(HomeAnswerKind::QueryAnswer, "客厅现在 23 度"), None), 31)),
        UiEvent::Dictation(home_status(
            answered("打开书房灯", "打开书房灯", answer(HomeAnswerKind::Error { code: "no_valid_targets".into() }, "抱歉，没有找到叫书房灯的设备"), None),
            32,
        )),
        UiEvent::Dictation(home_status(
            answered(
                "打开所有的灯",
                "打开所有的灯",
                HomeAnswer {
                    success: vec![home_target("客厅灯", "entity", Some("light.living_room"))],
                    failed: vec![home_target("卧室灯", "entity", Some("light.bedroom")), home_target("书房", "area", None)],
                    ..answer(HomeAnswerKind::ActionDone, "已打开部分灯")
                },
                None,
            ),
            33,
        )),
        UiEvent::Dictation(home_status(
            answered("把空调打开", "把空调打开", HomeAnswer { continue_conversation: true, ..answer(HomeAnswerKind::QueryAnswer, "要调到多少度？") }, None),
            34,
        )),
        UiEvent::Dictation(home_status(answered("晚安", "晚安", HomeAnswer { speech: None, ..answer(HomeAnswerKind::Unknown, "") }, None), 35)),
        // No Home Assistant set up: refused at the press, the microphone never opened.
        UiEvent::Dictation(home_status(
            DictationPhase::Failed { code: FailureCode::HomeUnavailable, message: "home: 没有设置 Home Assistant".into(), text: None },
            36,
        )),
        UiEvent::Dictation(home_status(
            DictationPhase::Failed { code: FailureCode::Home, message: "home: 连不上 Home Assistant：connection refused".into(), text: None },
            37,
        )),
    ]);
    events
}

/// A translation and a question on the wire (docs/dictation.md §39): recording, answered, refused
/// and kept in the history.
fn mode_events() -> Vec<UiEvent> {
    let status = |kind: TakeKind, session: u64, phase: DictationPhase| DictationStatus {
        kind,
        source: Some(voltip_core::RecordingSource::Microphone),
        ..DictationStatus::dictation(phase, session)
    };
    let listening = |started_at: u64| DictationPhase::Listening { started_at, ready: true, live: None, locked: false };
    let failed = |code: FailureCode, message: &str, text: Option<&str>| DictationPhase::Failed { code, message: message.into(), text: text.map(str::to_owned) };
    let translated = HistoryEntry {
        kind: TakeKind::Translate,
        raw_text: "明天下午三点开会".into(),
        text: "The meeting is at 3 p.m. tomorrow.".into(),
        output_language: Some("en".into()),
        vocabulary: None,
        ..history_entries().remove(0)
    };
    let asked = HistoryEntry {
        id: uuid(HISTORY_ID_2),
        kind: TakeKind::Ask,
        raw_text: ASK_QUESTION.into(),
        text: ASK_ANSWER.into(),
        outcome: Outcome::Answered,
        scene: None,
        preset: None,
        ..translated.clone()
    };
    // The answer the user asked to have in the selection's place.
    let replaced = HistoryEntry {
        id: uuid(HISTORY_ID_3),
        raw_text: EDIT_INSTRUCTION.into(),
        text: EDIT_REWRITE.into(),
        outcome: Outcome::Inserted { via: Via::Paste, check: None },
        edit: Some(EditRecord { instruction: EDIT_INSTRUCTION.into(), selection: EDIT_SELECTION.into() }),
        output_language: None,
        ..asked.clone()
    };
    // docs/dictation.md §39.11: a selection translated without a word being said: no recogniser.
    let selection = HistoryEntry {
        id: uuid(HISTORY_ID_4),
        kind: TakeKind::TranslateSelection,
        raw_text: SELECTED_TEXT.into(),
        text: SELECTED_TRANSLATED.into(),
        output_language: Some("zh".into()),
        asr_model: String::new(),
        asr_provider: None,
        asr_ms: 0,
        asr_note: None,
        glossary_sent: None,
        duration_ms: 0,
        timing: None,
        starred: false,
        ..asked.clone()
    };
    let mut events = vec![
        // The lone key is down, and a second key may follow: the pill waits.
        UiEvent::Dictation(DictationStatus { undecided: true, ..status(TakeKind::Dictation, 39, listening(AT_MS + 200)) }),
        // No key for either, and the pill as a new install has it.
        UiEvent::Dictation(status(TakeKind::Translate, 40, listening(AT_MS + 200))),
        // The question is about the selected text; the text itself is not in the status.
        UiEvent::Dictation(DictationStatus { has_selection: true, ..status(TakeKind::Ask, 41, listening(AT_MS + 200)) }),
        UiEvent::Dictation(status(
            TakeKind::Ask,
            41,
            DictationPhase::Replied { question: ASK_QUESTION.into(), text: ASK_ANSWER.into(), truncated: false, replacement: false, language: None },
        )),
        UiEvent::Dictation(status(
            TakeKind::Ask,
            42,
            DictationPhase::Replied { question: ASK_QUESTION.into(), text: "听写是".into(), truncated: true, replacement: false, language: None },
        )),
        UiEvent::Dictation(status(
            TakeKind::Ask,
            43,
            DictationPhase::Replied { question: ASK_QUESTION.into(), text: ASK_ANSWER.into(), truncated: false, replacement: true, language: None },
        )),
        // Nothing was inserted: the original is on the card, to be pasted or copied by hand.
        UiEvent::Dictation(status(TakeKind::Translate, 43, failed(FailureCode::Translate, "translate: 没有得到译文", Some("明天下午三点开会")))),
        UiEvent::Dictation(status(
            TakeKind::Translate,
            44,
            failed(FailureCode::TranslateUnavailable, "translate: 翻译需要 AI 服务，目前尚未配置。请在「AI 与模型」的「润色与问答模型」页添加并设为当前", None),
        )),
        UiEvent::Dictation(status(
            TakeKind::Ask,
            45,
            failed(FailureCode::AskUnavailable, "ask: AI 助手需要 AI 服务，目前尚未配置。请在「AI 与模型」的「润色与问答模型」页添加并设为当前", None),
        )),
        UiEvent::Dictation(status(
            TakeKind::TranslateSelection,
            46,
            DictationPhase::Processing { stage: ProcessingStage::Refining, started_at: AT_MS, stage_started_at: AT_MS, preview: None },
        )),
        UiEvent::Dictation(status(
            TakeKind::TranslateSelection,
            46,
            DictationPhase::Replied {
                question: SELECTED_TEXT.into(),
                text: SELECTED_TRANSLATED.into(),
                truncated: false,
                replacement: true,
                language: Some("zh".into()),
            },
        )),
        UiEvent::Dictation(status(
            TakeKind::TranslateSelection,
            47,
            failed(FailureCode::NoSelection, &voltip_core::DictationError::NoSelection.to_string(), None),
        )),
        history_event(vec![translated, asked, replaced, selection]),
    ];
    // A second key or the pill asked the recording take for another purpose, and did not get it.
    events.extend(SwitchRefusal::ALL.map(|why| UiEvent::Error { message: why.text().into(), switch_refused: Some(why) }));
    events
}

/// The scenes (docs/dictation.md §18.1): one with every override and a title keyword, one plain
/// and switched off, and a built-in one (§18.10) that lists no application yet.
fn scenes() -> Vec<Scene> {
    let legal = BuiltinScene::Legal.template(Platform::Windows);
    vec![
        Scene {
            id: uuid(SCENE_ID),
            name: "代码评审".into(),
            enabled: true,
            matching: SceneMatch { apps: vec!["chrome".into(), "code".into()], title_contains: vec!["Pull request".into()] },
            overrides: SceneOverrides {
                dictionary_ids: vec![uuid::Uuid::nil()],
                refine_enabled: Some(true),
                refine_preset: Some(PresetId::Builtin(BuiltinPreset::Formal)),
                output_mode: Some(OutputMode::StreamingFinal),
                language: Some("en".into()),
                chinese_script: Some(ChineseScript::AsIs),
                prompt: Some("这是代码评审意见：保留代码标识符原样。".into()),
                // docs/dictation.md §21.7: this scene's takes are written in English.
                output_language: Some("en".into()),
            },
            created_at_ms: AT_MS - 86_400_000,
            updated_at_ms: AT_MS - 3_600_000,
            builtin: None,
        },
        Scene {
            id: uuid(SCENE_ID_2),
            name: "聊天".into(),
            enabled: false,
            matching: SceneMatch { apps: vec!["slack".into(), "wechat".into()], title_contains: Vec::new() },
            overrides: SceneOverrides { refine_preset: Some(PresetId::Builtin(BuiltinPreset::Punctuation)), ..SceneOverrides::default() },
            created_at_ms: AT_MS,
            updated_at_ms: AT_MS,
            builtin: None,
        },
        Scene {
            id: uuid(SCENE_ID_3),
            name: legal.name,
            enabled: legal.enabled,
            matching: legal.matching,
            overrides: legal.overrides,
            created_at_ms: AT_MS,
            updated_at_ms: AT_MS,
            builtin: Some(BuiltinScene::Legal),
        },
    ]
}

/// The custom presets (docs/dictation.md §21): one, the one the engine settings name.
fn custom_presets() -> Vec<CustomPreset> {
    vec![CustomPreset {
        id: uuid(PRESET_ID),
        name: "周报".into(),
        prompt: "把正文整理成周报：本周完成、下周计划、风险三部分。".into(),
        created_at_ms: AT_MS - 86_400_000,
        updated_at_ms: AT_MS,
    }]
}

/// The take's context (docs/dictation.md §18.6): the app in front and the scene that matched.
fn take_context() -> TakeContext {
    TakeContext {
        app: AppRef { id: "code".into(), name: "Code".into() }, scene: Some(SceneRef { id: uuid(SCENE_ID), name: "代码评审".into(), builtin: None })
    }
}

/// When the steps of the sample take happened (docs/dictation.md §30.1): the device opened before
/// its first samples, the key came up at 3.4 s, 150 ms of extra recording, then recognition, the
/// clean-up and the paste.
fn take_timing() -> voltip_core::dictation::TakeTiming {
    voltip_core::dictation::TakeTiming {
        pressed_at: AT_MS - 7_000,
        device_open_ms: Some(38),
        first_audio_ms: Some(212),
        first_text_ms: Some(640),
        released_ms: Some(3_412),
        tail_ms: 150,
        asr_ms: 655,
        refine_ms: Some(2_410),
        insert_ms: 96,
        // A dictation: no home step (docs/dictation.md §36).
        home_ms: None,
        done_ms: 6_731,
    }
}

fn done_phase() -> DictationPhase {
    DictationPhase::Done {
        text: REFINED_TEXT.into(),
        raw_text: RAW_TEXT.into(),
        chars: REFINED_TEXT.chars().count(),
        via: Via::Paste,
        refined: true,
        duration_ms: 3200,
        asr_ms: 640,
        refine_ms: Some(2400),
        refine_failure: None,
        refine_error: None,
        mode: OutputMode::WholeTake,
        segments: None,
        live_error: None,
        clipboard_code: None,
        // docs/dictation.md §28: the insert check saw the text at the caret.
        check: Some(InsertCheck::Written),
        timing: Some(Box::new(take_timing())),
        rest: None,
    }
}

/// `Done` in `streaming_final` (docs/dictation.md §12): the flushed stream's sentences are the
/// text, the whole-take transcriber never ran (`asr_ms` is the finalisation time).
fn streamed_done_phase() -> DictationPhase {
    DictationPhase::Done {
        text: REFINED_TEXT.into(),
        raw_text: RAW_TEXT.into(),
        chars: REFINED_TEXT.chars().count(),
        via: Via::Paste,
        refined: true,
        duration_ms: 3200,
        asr_ms: 45,
        refine_ms: Some(2400),
        refine_failure: None,
        refine_error: None,
        mode: OutputMode::StreamingFinal,
        segments: Some(stream_segments()),
        live_error: None,
        clipboard_code: None,
        check: None,
        timing: None,
        rest: None,
    }
}

/// `Done` of a streaming mode that fell back to the whole take before the first sentence (§12):
/// `mode` reads `whole_take`, `live_error` says why.
fn fallen_back_done_phase() -> DictationPhase {
    match done_phase() {
        DictationPhase::Done { text, raw_text, chars, via, refined, duration_ms, asr_ms, refine_ms, refine_error, refine_failure, .. } => {
            DictationPhase::Done {
                text,
                raw_text,
                chars,
                via,
                refined,
                duration_ms,
                asr_ms,
                refine_ms,
                refine_error,
                refine_failure,
                mode: OutputMode::WholeTake,
                segments: None,
                live_error: Some("open: asr: 实时识别模型未下载：实时预览".into()),
                clipboard_code: None,
                check: None,
                timing: None,
                rest: None,
            }
        }
        other => other,
    }
}

/// The two sentences of the sample take as the streaming recogniser committed them.
fn stream_segments() -> Vec<Segment> {
    vec![
        Segment { text: LIVE_COMMITTED.into(), refined: None, start_ms: 0, end_ms: 1480 },
        Segment { text: "然后加上错误处理".into(), refined: None, start_ms: 1480, end_ms: 3200 },
    ]
}

/// 用 AI 预设处理's result as a long entry carries it (docs/dictation.md §22).
fn processed_text() -> ProcessedText {
    ProcessedText {
        text: "- 预算已批准\n- 下周三前提交方案".into(),
        preset: PresetRef { id: PresetId::Builtin(BuiltinPreset::Notes), name: "要点整理".into() },
        at_ms: AT_MS + 60_000,
    }
}

fn history_entries() -> Vec<HistoryEntry> {
    vec![
        HistoryEntry {
            id: uuid(HISTORY_ID),
            at_ms: AT_MS,
            raw_text: RAW_TEXT.into(),
            text: REFINED_TEXT.into(),
            refined: true,
            asr_model: ASR_MODEL.into(),
            // docs/dictation.md §29: the local engine's GPU failed and the CPU did the take.
            asr_note: Some(voltip_core::dictation::AsrNote::GpuFailedRanOnCpu),
            // docs/dictation.md §3.14: the selected providers' models wrote it.
            asr_provider: Some(ProviderId::Builtin),
            asr_fallback: None,
            refine_model: Some(REFINE_MODEL.into()),
            refine_provider: Some(ProviderId::Groq),
            refine_fallback: None,
            duration_ms: 3200,
            asr_ms: 640,
            refine_ms: Some(2400),
            refine_failure: None,
            refine_error: None,
            // docs/dictation.md §28: the insert check could not tell.
            outcome: Outcome::Inserted { via: Via::Paste, check: Some(InsertCheck::Unconfirmed) },
            starred: true,
            mode: OutputMode::WholeTake,
            segments: None,
            live_error: None,
            vocabulary: Some(vocabulary_hits()),
            kind: TakeKind::Dictation,
            edit: None,
            app: Some(AppRef { id: "code".into(), name: "Code".into() }),
            scene: Some(SceneRef { id: uuid(SCENE_ID), name: "代码评审".into(), builtin: None }),
            preset: Some(PresetRef { id: PresetId::Builtin(BuiltinPreset::Formal), name: "书面语".into() }),
            output_language: None,
            origin: None,
            processed: None,
            corrected: None,
            file: None,
            // docs/dictation.md §30.1, §30.5: the take's timeline; its recognition got the glossary.
            timing: Some(take_timing()),
            dictionary_id: None,
            glossary_sent: Some(true),
        },
        HistoryEntry {
            id: uuid(HISTORY_ID_2),
            at_ms: AT_MS - 60_000,
            raw_text: "测试一下".into(),
            text: "测试一下".into(),
            refined: false,
            asr_model: ASR_MODEL.into(),
            asr_note: None,
            // docs/dictation.md §3.14: the selected service failed and the built-in one stood in.
            asr_provider: Some(ProviderId::Builtin),
            asr_fallback: Some(voltip_core::dictation::SwitchReason::Outage),
            refine_model: None,
            refine_provider: None,
            refine_fallback: None,
            duration_ms: 900,
            asr_ms: 410,
            refine_ms: None,
            // docs/dictation.md §3.6: the clean-up was turned down, the raw text went in; the
            // service's words stay for the technical details.
            refine_failure: Some(RefineFailure::RateLimited),
            refine_error: Some("服务繁忙：refine service overloaded (HTTP 503): This model is currently experiencing high demand.".into()),
            // Written before the fallback codes (2026-09-29): no `code`.
            outcome: Outcome::Clipboard { reason: "没有可粘贴的前台窗口".into(), code: None },
            starred: false,
            mode: OutputMode::WholeTake,
            segments: None,
            live_error: None,
            vocabulary: None,
            kind: TakeKind::Dictation,
            edit: None,
            app: None,
            scene: None,
            preset: None,
            output_language: None,
            origin: None,
            processed: None,
            corrected: None,
            file: None,
            timing: None,
            dictionary_id: None,
            glossary_sent: None,
        },
        // docs/dictation.md §19: the instruction is the raw text, the rewrite the text.
        HistoryEntry {
            id: uuid(HISTORY_ID_3),
            at_ms: AT_MS - 120_000,
            raw_text: EDIT_INSTRUCTION.into(),
            text: EDIT_REWRITE.into(),
            refined: true,
            asr_model: ASR_MODEL.into(),
            asr_note: None,
            asr_provider: None,
            asr_fallback: None,
            refine_model: Some(REFINE_MODEL.into()),
            refine_provider: None,
            refine_fallback: None,
            duration_ms: 1400,
            asr_ms: 380,
            refine_ms: Some(900),
            refine_failure: None,
            refine_error: None,
            // docs/dictation.md §28: the rewrite never reached the field (the 没有写进去 card).
            outcome: Outcome::Inserted { via: Via::Paste, check: Some(InsertCheck::NotWritten) },
            starred: false,
            mode: OutputMode::WholeTake,
            segments: None,
            live_error: None,
            vocabulary: None,
            kind: TakeKind::Edit,
            edit: Some(EditRecord { instruction: EDIT_INSTRUCTION.into(), selection: EDIT_SELECTION.into() }),
            // An edit carries the app it ran in, never a scene (docs/dictation.md §19).
            app: Some(AppRef { id: "slack".into(), name: "Slack".into() }),
            scene: None,
            preset: None,
            output_language: None,
            origin: None,
            processed: None,
            corrected: None,
            file: None,
            timing: None,
            dictionary_id: None,
            glossary_sent: None,
        },
        // docs/dictation.md §20.6: text a phone sent, inserted as it was.
        HistoryEntry {
            id: uuid(HISTORY_ID_4),
            at_ms: AT_MS - 180_000,
            raw_text: "会议改到三点".into(),
            text: "会议改到三点".into(),
            refined: false,
            asr_model: String::new(),
            asr_note: None,
            asr_provider: None,
            asr_fallback: None,
            refine_model: None,
            refine_provider: None,
            refine_fallback: None,
            duration_ms: 0,
            asr_ms: 0,
            refine_ms: None,
            refine_failure: None,
            refine_error: None,
            outcome: Outcome::Inserted { via: Via::Paste, check: None },
            starred: false,
            mode: OutputMode::WholeTake,
            segments: None,
            live_error: None,
            vocabulary: None,
            kind: TakeKind::Dictation,
            edit: None,
            app: None,
            scene: None,
            preset: None,
            output_language: None,
            origin: Some(EntryOrigin { device: "Pixel 8".into(), kind: OriginKind::Typed }),
            processed: None,
            corrected: None,
            file: None,
            timing: None,
            dictionary_id: None,
            glossary_sent: None,
        },
    ]
}

/// An imported file's entry (docs/dictation.md §31): its file's name and length, its segments with
/// their times and, where the polish ran, the polished text of each.
fn imported_history_entry() -> HistoryEntry {
    HistoryEntry {
        id: uuid(HISTORY_ID_5),
        at_ms: AT_MS - 240_000,
        raw_text: "嗯今天我们讨论一下进度然后呢就是下周发布".into(),
        text: "今天我们讨论一下进度。下周发布。".into(),
        refined: true,
        asr_model: "whisper-large-v3".into(),
        asr_note: None,
        asr_provider: None,
        asr_fallback: None,
        refine_model: Some("llama-3.3-70b-versatile".into()),
        refine_provider: None,
        refine_fallback: None,
        duration_ms: 9_500,
        asr_ms: 1_800,
        refine_ms: Some(1_200),
        refine_failure: None,
        refine_error: None,
        outcome: Outcome::Inserted { via: Via::Clipboard, check: None },
        starred: false,
        mode: OutputMode::WholeTake,
        segments: Some(vec![
            Segment { text: "嗯今天我们讨论一下进度".into(), refined: Some("今天我们讨论一下进度。".into()), start_ms: 0, end_ms: 4_000 },
            Segment { text: "然后呢就是下周发布".into(), refined: Some("下周发布。".into()), start_ms: 4_000, end_ms: 9_500 },
        ]),
        live_error: None,
        vocabulary: None,
        kind: TakeKind::Dictation,
        edit: None,
        app: None,
        scene: None,
        preset: Some(PresetRef { id: PresetId::Builtin(BuiltinPreset::Proofread), name: "校对".into() }),
        output_language: None,
        origin: None,
        processed: None,
        corrected: None,
        file: Some(ImportedFile { name: "季度会议.mp4".into(), duration_ms: 9_500 }),
        timing: None,
        dictionary_id: None,
        glossary_sent: Some(false),
    }
}

/// The import queue (docs/dictation.md §31): a job in every state, and every reason one fails.
fn imports_view() -> ImportsView {
    let job = |i: usize, name: &str, state: ImportState| ImportJob {
        id: uuid(IMPORT_IDS[i]),
        name: name.into(),
        size: 48_213_504,
        duration_ms: None,
        paused: false,
        state,
    };
    let failed = |i: usize, failure: ImportFailure, resumable: bool| job(i, "失败的文件.mkv", ImportState::Failed { failure, resumable });
    ImportsView {
        available: true,
        extensions: ["mp3", "m4a", "mp4", "mkv"].map(String::from).to_vec(),
        jobs: vec![
            ImportJob { duration_ms: Some(1_800_000), paused: true, ..job(0, "季度会议.mp4", ImportState::Recognizing { done: 12, total: 240 }) },
            job(1, "访谈.m4a", ImportState::Queued),
            job(2, "讲座.mov", ImportState::Decoding { pct: Some(42) }),
            job(3, "播客.mp3", ImportState::Decoding { pct: None }),
            ImportJob { duration_ms: Some(1_800_000), ..job(4, "课堂.webm", ImportState::Polishing { done: 3, total: 238 }) },
            ImportJob { duration_ms: Some(9_500), ..job(5, "季度会议.mp4", ImportState::Done { entry: uuid(HISTORY_ID_5), polish_failed: 2 }) },
            failed(6, ImportFailure::Recognition { detail: "额度已用完：quota exceeded (HTTP 429)".into() }, true),
            failed(7, ImportFailure::UnsupportedCodec { codec: "AC-3".into() }, false),
            failed(8, ImportFailure::Unreadable { detail: "No such file or directory (os error 2)".into() }, false),
            failed(9, ImportFailure::UnsupportedFormat, false),
            failed(10, ImportFailure::NoAudio, false),
            failed(11, ImportFailure::Corrupt { detail: "it ends after 12.0 s of 60.0 s".into() }, false),
            ImportJob {
                state: ImportState::Failed { failure: ImportFailure::Storage { detail: "No space left on device (os error 28)".into() }, resumable: false },
                ..failed(12, ImportFailure::NoSpeech, false)
            },
        ],
    }
}

/// What the dictionary and the rules did to the first history entry (docs/dictation.md §16.3).
fn vocabulary_hits() -> VocabularyHits {
    VocabularyHits { corrections: vec![VocabularyHit { id: uuid(DICT_ID), count: 1 }], rules: vec![VocabularyHit { id: uuid(RULE_ID_2), count: 2 }] }
}

/// The personal dictionary (docs/dictation.md §16.1): a manual entry and one added from history.
fn dictionary() -> Vec<DictionaryEntry> {
    vec![
        DictionaryEntry {
            id: uuid(DICT_ID),
            term: "fetchUser".into(),
            heard_as: vec!["fetch user".into(), "费驰优瑟".into()],
            enabled: true,
            source: EntrySource::Manual,
            created_at_ms: AT_MS - 86_400_000,
            updated_at_ms: AT_MS - 3_600_000,
        },
        DictionaryEntry {
            id: uuid(DICT_ID_2),
            term: "good idea".into(),
            heard_as: vec!["谷歌IDR".into()],
            enabled: false,
            source: EntrySource::History { history_id: uuid(HISTORY_ID) },
            created_at_ms: AT_MS,
            updated_at_ms: AT_MS,
        },
        // docs/dictation.md §25: written by an AI tool over the MCP service.
        DictionaryEntry {
            id: uuid(DICT_ID_3),
            term: "Voltip".into(),
            heard_as: vec!["维他命".into()],
            enabled: true,
            source: EntrySource::Mcp { client: "claude-code".into() },
            created_at_ms: AT_MS,
            updated_at_ms: AT_MS,
        },
    ]
}

/// The replacement rules (docs/dictation.md §16.1): one literal, one regex.
/// The pairs the learning suggestions leave out (docs/dictation.md §16.10), oldest first.
fn ignored_pairs() -> Vec<voltip_core::vocabulary::IgnoredPair> {
    use voltip_core::vocabulary::IgnoredPair;
    vec![
        IgnoredPair { heard: "集成".into(), polished: "继承".into(), at_ms: AT_MS - 86_400_000 },
        IgnoredPair { heard: "提成".into(), polished: "集成".into(), at_ms: AT_MS },
    ]
}

fn rules() -> Vec<ReplacementRule> {
    vec![
        ReplacementRule {
            id: uuid(RULE_ID),
            name: "git push".into(),
            kind: RuleKind::Literal,
            pattern: "给他push".into(),
            replacement: "git push".into(),
            case_sensitive: true,
            enabled: true,
            created_at_ms: AT_MS - 86_400_000,
            updated_at_ms: AT_MS - 86_400_000,
            source: EntrySource::Manual,
            pending: false,
        },
        ReplacementRule {
            id: uuid(RULE_ID_2),
            name: "PR 编号".into(),
            kind: RuleKind::Regex,
            pattern: r"\bpr (\d+)".into(),
            replacement: "PR #$1".into(),
            case_sensitive: false,
            enabled: false,
            created_at_ms: AT_MS,
            updated_at_ms: AT_MS,
            source: EntrySource::Manual,
            pending: false,
        },
        // docs/dictation.md §25: an AI tool's rule, off until the user approves it.
        ReplacementRule {
            id: uuid(RULE_ID_3),
            name: "非书 → 飞书".into(),
            kind: RuleKind::Literal,
            pattern: "非书".into(),
            replacement: "飞书".into(),
            case_sensitive: true,
            enabled: false,
            created_at_ms: AT_MS,
            updated_at_ms: AT_MS,
            source: EntrySource::Mcp { client: "claude-code".into() },
            pending: true,
        },
    ]
}

/// docs/dictation.md §25: the MCP service running, a client heard from, a write that can be undone,
/// a rule waiting for approval and a read of the full history.
fn mcp_status() -> McpStatus {
    McpStatus {
        available: true,
        phase: ServePhase::Running,
        address: Some("http://127.0.0.1:47841/mcp".into()),
        error: None,
        clients: vec![McpClient { name: "claude-code".into(), last_seen_ms: AT_MS }],
        activity: vec![
            McpActivity {
                id: uuid(MCP_ACTIVITY_ID),
                at_ms: AT_MS,
                client: "claude-code".into(),
                action: McpAction::AddEntry,
                subject: Some("Voltip".into()),
                count: None,
                range: None,
                pending: false,
                undoable: true,
                undone: false,
            },
            McpActivity {
                id: uuid(MCP_ACTIVITY_ID_2),
                at_ms: AT_MS - 60_000,
                client: "claude-code".into(),
                action: McpAction::AddRule,
                subject: Some("非书 → 飞书".into()),
                count: None,
                range: None,
                pending: true,
                undoable: true,
                undone: false,
            },
            McpActivity {
                id: uuid(MCP_ACTIVITY_ID_3),
                at_ms: AT_MS - 120_000,
                client: "codex".into(),
                action: McpAction::SearchHistory,
                subject: None,
                count: Some(12),
                range: Some(HistoryRange::Last30Days),
                pending: false,
                undoable: false,
                undone: false,
            },
        ],
    }
}

/// A `live_inject` entry (docs/dictation.md §12): the sentences it pasted, no refinement, and the
/// reason the stream stopped early (the remainder was transcribed and pasted last).
fn live_inject_history_entry() -> HistoryEntry {
    HistoryEntry {
        raw_text: RAW_TEXT.into(),
        text: RAW_TEXT.into(),
        refined: false,
        refine_model: None,
        refine_ms: None,
        asr_ms: 380,
        mode: OutputMode::LiveInject,
        segments: Some(stream_segments()),
        live_error: Some("live tap overrun: the decoder fell behind the microphone".into()),
        // A built-in scene (§18.10) is named by its category; the interface shows its own name.
        app: Some(AppRef { id: "winword".into(), name: "Word".into() }),
        scene: Some(SceneRef { id: uuid(SCENE_ID_3), name: "legal".into(), builtin: Some(BuiltinScene::Legal) }),
        preset: None,
        ..history_entries().remove(0)
    }
}

/// `EngineSettings` selecting a local model on a chosen GPU with a thread count (what
/// `settings_set_engines` sends to activate one), with the §12 fields set so the one command
/// sample carries every key.
fn local_engine_settings() -> EngineSettings {
    EngineSettings {
        asr_provider: ProviderId::Local,
        local_model: Some(PARAFORMER_ID.into()),
        local_device: LocalDevice::Gpu,
        local_gpu: Some("Vulkan0".into()),
        local_threads: Some(4),
        output_mode: OutputMode::StreamingFinal,
        vad_trim: true,
        chinese_script: ChineseScript::Traditional,
        // docs/dictation.md §11.10: 服务商的实时文字 off, away from its default.
        provider_preview: false,
        ..engine_settings()
    }
}

/// The resolved status on-device: no host, readiness from the library (the Paraformer entry is
/// installed or still downloading).
fn local_engine_status(ready: bool) -> EngineStatus {
    let library: Vec<ModelState> = models_installed_and_downloading()
        .into_iter()
        .map(|m| {
            if m.id == PARAFORMER_ID && ready {
                ModelState { state: ModelInstallState::Installed { path: format!("{MODELS_DIR}\\{PARAFORMER_ID}"), installed_at: TRUSTED_AT }, ..m }
            } else if m.id == STREAMING_ID && !ready {
                ModelState { state: ModelInstallState::NotInstalled, ..m }
            } else {
                m
            }
        })
        .collect();
    ResolvedEngines::resolve_with_models(&local_engine_settings(), &user_keys(), &BUILT, &library).status()
}

/// The catalogue as the UI sees it, in the states `state.json` shows: the default (balanced) tier
/// installed and active, the light tiers not installed / downloading, the streaming model installed
/// (never active: it only previews).
fn models_installed_and_downloading() -> Vec<ModelState> {
    let offline = vec![CAPABILITY_OFFLINE.to_owned()];
    vec![
        ModelState {
            id: QWEN_ID.into(),
            name: "均衡".into(),
            engine: "transcribe_cpp".into(),
            tier: "balanced".into(),
            capabilities: offline.clone(),
            languages: ["zh", "en", "ja", "ko", "yue", "de", "fr", "es", "ru", "ar"].map(String::from).to_vec(),
            size_bytes: QWEN_BYTES,
            description: "推荐；Qwen3-ASR 0.6B，30 语种自动识别，自带标点；690 MB".into(),
            recommended: true,
            repo: "handy-computer/Qwen3-ASR-0.6B-gguf".into(),
            dir: format!("{MODELS_DIR}\\{QWEN_ID}"),
            files: model_files("handy-computer/Qwen3-ASR-0.6B-gguf", &[("Qwen3-ASR-0.6B-Q6_K.gguf", 690_417_824)]),
            package: None,
            terms: None,
            active: true,
            state: ModelInstallState::Installed { path: format!("{MODELS_DIR}\\{QWEN_ID}"), installed_at: TRUSTED_AT },
        },
        ModelState {
            id: SENSE_VOICE_ID.into(),
            name: "轻量".into(),
            engine: "sense_voice".into(),
            tier: "light".into(),
            capabilities: offline.clone(),
            languages: ["zh", "en", "ja", "ko", "yue"].map(String::from).to_vec(),
            size_bytes: SENSE_VOICE_BYTES,
            description: "SenseVoice Small，中英日韩粤，自带标点与数字规整（ITN）；240 MB".into(),
            recommended: false,
            repo: "csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17".into(),
            dir: format!("{MODELS_DIR}\\{SENSE_VOICE_ID}"),
            files: model_files("csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17", &[("model.int8.onnx", 239_233_841), ("tokens.txt", 315_894)]),
            package: None,
            terms: None,
            active: false,
            state: ModelInstallState::NotInstalled,
        },
        ModelState {
            id: PARAFORMER_ID.into(),
            name: "轻量 · 中文".into(),
            engine: "paraformer".into(),
            tier: "light".into(),
            capabilities: offline,
            languages: ["zh", "en"].map(String::from).to_vec(),
            size_bytes: PARAFORMER_BYTES,
            description: "Paraformer 中文（含方言）更准，中英混读；无标点，开启 AI 润色可补；227 MB".into(),
            recommended: false,
            repo: "csukuangfj/sherpa-onnx-paraformer-zh-2024-03-09".into(),
            dir: format!("{MODELS_DIR}\\{PARAFORMER_ID}"),
            files: model_files("csukuangfj/sherpa-onnx-paraformer-zh-2024-03-09", &[("model.int8.onnx", 227_330_205), ("tokens.txt", 75_354)]),
            package: None,
            terms: None,
            active: false,
            state: ModelInstallState::Downloading { received: 104_857_600, total: 227_330_205, file: "model.int8.onnx".into() },
        },
        ModelState {
            id: STREAMING_ID.into(),
            name: "实时预览".into(),
            engine: "zipformer_streaming".into(),
            tier: "streaming".into(),
            capabilities: vec![CAPABILITY_STREAMING.to_owned()],
            languages: ["zh", "en"].map(String::from).to_vec(),
            size_bytes: STREAMING_BYTES,
            description: "边说边出字的预览模型（Zipformer 流式，中英混读，自带标点）；使用内置服务、实时识别模型或「整段输出」时只用于显示；169 MB".into(),
            recommended: false,
            repo: "csukuangfj/sherpa-onnx-x-asr-480ms-streaming-zipformer-transducer-zh-en-punct-int8-2026-06-05".into(),
            dir: format!("{MODELS_DIR}\\{STREAMING_ID}"),
            // Published as a package (docs/dictation.md §29.12): its files list no address of their own.
            files: [
                ("encoder.int8.onnx", 155_278_641),
                ("decoder.onnx", 11_309_084),
                ("joiner.int8.onnx", 2_581_422),
                ("tokens.txt", 58_806),
                ("bpe.model", 119_265),
            ]
            .map(|(name, size_bytes)| ModelFileView { name: name.into(), size_bytes, urls: Vec::new() })
            .to_vec(),
            package: Some(ModelPackageView {
                name: format!("{STREAMING_PACKAGE}.tar.bz2"),
                urls: vec![format!("https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/{STREAMING_PACKAGE}.tar.bz2")],
            }),
            terms: None,
            active: false,
            state: ModelInstallState::Installed { path: format!("{MODELS_DIR}\\{STREAMING_ID}"), installed_at: TRUSTED_AT },
        },
        // docs/dictation.md §10.10: English medical dictation, whole takes only, under Google's
        // HAI-DEF terms, not agreed to yet.
        ModelState {
            id: MEDASR_ID.into(),
            name: "医学口述".into(),
            engine: "transcribe_cpp".into(),
            tier: "medical".into(),
            capabilities: vec![CAPABILITY_OFFLINE.to_owned(), CAPABILITY_WHOLE_TAKE_ONLY.to_owned()],
            languages: vec!["en".into()],
            size_bytes: MEDASR_BYTES,
            description: "Google MedASR，只识别英文，面向医学口述，输出需人工核对，不能用于诊断；按 Google HAI-DEF 使用条款提供；128 MB".into(),
            recommended: false,
            repo: "handy-computer/medasr-gguf".into(),
            dir: format!("{MODELS_DIR}\\{MEDASR_ID}"),
            files: model_files("handy-computer/medasr-gguf", &[("medasr-Q8_0.gguf", MEDASR_BYTES)]),
            package: None,
            terms: Some(ModelTermsView { kind: ModelTerms::HaiDef, accepted: false }),
            active: false,
            state: ModelInstallState::NotInstalled,
        },
    ]
}

/// A model's files with the two public addresses each, as `ModelStore::view` reports them.
fn model_files(repo: &str, files: &[(&str, u64)]) -> Vec<ModelFileView> {
    files
        .iter()
        .map(|(name, size)| ModelFileView {
            name: (*name).to_owned(),
            size_bytes: *size,
            urls: ["https://huggingface.co", "https://hf-mirror.com"].map(|base| format!("{base}/{repo}/resolve/main/{name}")).to_vec(),
        })
        .collect()
}

/// Every remaining `ModelInstallState` variant: verifying, failed (`.part` kept), an incomplete
/// manual import (docs/dictation.md §10), not installed.
fn models_other_states() -> Vec<ModelState> {
    let base = models_installed_and_downloading();
    vec![
        ModelState { active: false, state: ModelInstallState::Verifying, ..base[0].clone() },
        ModelState {
            state: ModelInstallState::ImportIncomplete { missing: vec!["tokens.txt".into()], mismatched: vec!["model.int8.onnx".into()] },
            ..base[1].clone()
        },
        ModelState { active: true, state: ModelInstallState::Failed { message: "sha256 mismatch: model.int8.onnx".into(), package: None }, ..base[2].clone() },
        // The streaming model downloads as a package (docs/dictation.md §29.12).
        ModelState {
            state: ModelInstallState::Downloading { received: 52_428_800, total: 133_895_136, file: format!("{STREAMING_PACKAGE}.tar.bz2") },
            ..base[3].clone()
        },
    ]
}

/// A package that could not be used (docs/dictation.md §29.12), each problem once.
fn models_package_failed() -> Vec<ModelState> {
    let streaming = models_installed_and_downloading().remove(3);
    [
        PackageProblem::Broken,
        PackageProblem::Missing { files: vec!["tokens.txt".into()] },
        PackageProblem::Mismatched { files: vec!["decoder.onnx".into(), "bpe.model".into()] },
    ]
    .into_iter()
    .map(|problem| ModelState {
        state: ModelInstallState::Failed { message: "模型包无法使用：压缩包损坏或不完整".into(), package: Some(problem) },
        ..streaming.clone()
    })
    .collect()
}

/// The live preview while listening (docs/dictation.md §11): one committed sentence, one in progress.
fn live_text() -> LiveText {
    LiveText {
        committed: vec![Segment { text: LIVE_COMMITTED.into(), refined: None, start_ms: 0, end_ms: 1480 }],
        current: LIVE_CURRENT.into(),
        degraded: None,
        injected: 0,
        // docs/dictation.md §11.10: the library's model shows these words.
        source: Some(LiveSource::Local),
        provider: None,
        // §12: a streaming take's live text (its notices on the pill); no window switch yet.
        streaming: true,
        switched: false,
    }
}

fn models_not_installed() -> Vec<ModelState> {
    models_installed_and_downloading().into_iter().map(|m| ModelState { active: false, state: ModelInstallState::NotInstalled, ..m }).collect()
}

fn engine_status() -> EngineStatus {
    let resolved = ResolvedEngines::resolve_with_models(&engine_settings(), &user_keys(), &BUILT, &models_installed_and_downloading());
    // docs/dictation.md §3.5: the built-in recognition ran out of quota at the sample's time, so it
    // is tried again a day later; §3.14: the first fallback model failed and is skipped for a
    // minute, so the model of this device is in use. While it stands in, the streaming modes run
    // whole and the built-in service does not preview (2026-11-24): the Live preview model shows
    // its words.
    let ledger = voltip_core::dictation::QuotaLedger::with_clock(|| AT_MS);
    ledger.mark(resolved.asr_fallback.selected.as_ref().expect("the sample's fallback models run"), voltip_core::dictation::SwitchReason::Quota);
    let custom = resolved.asr_fallback.targets().find(|t| t.provider == ProviderId::Custom).expect("the custom fallback model is ready");
    ledger.mark(&custom.key, voltip_core::dictation::SwitchReason::Outage);
    let mut status = resolved.status_with(&ledger);
    // docs/dictation.md §3.3: the models Groq listed for its saved key.
    let groq = status.providers.iter_mut().find(|p| p.id == ProviderId::Groq).and_then(|p| p.llm.as_mut()).expect("Groq offers clean-up");
    groq.listed = vec!["openai/gpt-oss-120b".into(), "qwen/qwen3.8-27b".into()];
    status
}

/// [`engine_status`] without the ledger's marks: the built-in service has its day, so it previews
/// and writes the text of the streaming modes; the engines events derived from it are states the
/// core resolves (the review of 2026-11-24: on the marked status they were not).
fn engine_status_unmarked() -> EngineStatus {
    let resolved = ResolvedEngines::resolve_with_models(&engine_settings(), &user_keys(), &BUILT, &models_installed_and_downloading());
    let mut status = resolved.status();
    let groq = status.providers.iter_mut().find(|p| p.id == ProviderId::Groq).and_then(|p| p.llm.as_mut()).expect("Groq offers clean-up");
    groq.listed = vec!["openai/gpt-oss-120b".into(), "qwen/qwen3.8-27b".into()];
    status
}

/// The status of a build whose built-in clean-up stopped (docs/dictation.md §3.19): recognition
/// runs on the built-in service, the clean-up set to it reads `builtin_retired`, and so does its
/// row among the fallback models.
fn engine_status_refine_retired() -> EngineStatus {
    let recognition_only = BuiltIn { refine_url: None, refine_api_key: None, ..BUILT };
    let engines = EngineSettings {
        llm_provider: ProviderId::Builtin,
        llm_fallback: FallbackSettings {
            enabled: true,
            on_outage: false,
            models: vec![
                FallbackModel { provider: ProviderId::Builtin, model: String::new() },
                FallbackModel { provider: ProviderId::Groq, model: "qwen/qwen3.8-27b".into() },
            ],
        },
        ..engine_settings()
    };
    let status = ResolvedEngines::resolve_with_models(&engines, &user_keys(), &recognition_only, &models_installed_and_downloading()).status();
    assert_eq!(status.refine_issue, Some(voltip_core::EngineIssue::BuiltinRetired));
    status
}

fn devices() -> Vec<DeviceView> {
    vec![
        DeviceView { device: phone_device(), connection: DeviceConnection::Online },
        DeviceView { device: tablet_device(), connection: DeviceConnection::IdentityChanged { presented_fingerprint: TABLET_KEY.fingerprint() } },
    ]
}

/// The audio cache (docs/dictation.md §26) with a recording of every status, and a long one kept as
/// its compressed parts (§26.2).
fn audio_cache() -> AudioCacheView {
    let app = Some(AppRef { id: "code".into(), name: "Visual Studio Code".into() });
    let recording = |id: &str, ago: u64, status: KeptStatus| KeptRecording {
        id: uuid(id),
        kind: TakeKind::Dictation,
        at_ms: AT_MS - ago,
        duration_ms: 6_800,
        bytes: 217_644,
        app: app.clone(),
        status,
        format: KeptFormat::Wav,
    };
    let recordings = vec![
        recording(RECORDING_ID, 0, KeptStatus::Pending),
        recording(RECORDING_ID_2, 60_000, KeptStatus::Failed { code: FailureCode::Asr, message: "asr: 请求超时".into() }),
        recording(RECORDING_ID_3, 120_000, KeptStatus::Recognized { entry: uuid(HISTORY_ID) }),
        recording(RECORDING_ID_4, 180_000, KeptStatus::Cancelled),
        KeptRecording {
            app: None,
            // docs/dictation.md §39.2: a translation that failed can be translated again.
            kind: TakeKind::Translate,
            duration_ms: 3_725_000,
            bytes: 10_057_500,
            format: KeptFormat::Opus,
            ..recording(HISTORY_ID_2, 240_000, KeptStatus::Interrupted)
        },
    ];
    let bytes = recordings.iter().map(|r| r.bytes).sum();
    AudioCacheView { available: true, recordings, bytes }
}

/// Where the model library is (docs/dictation.md §10.9): a chosen folder, a move to another one
/// halfway, and how the move before it ended.
fn models_location() -> ModelsLocationView {
    ModelsLocationView {
        available: true,
        dir: "D:\\Voltip\\models".into(),
        custom: true,
        default_dir: "C:\\Users\\me\\AppData\\Roaming\\dev.voltip.desktop\\models".into(),
        moving: Some(ModelsMove { to: "E:\\Models".into(), moved_bytes: 268_435_456, total_bytes: 930_170_389 }),
        last: Some(ModelsMoveOutcome::Moved { dir: "D:\\Voltip\\models".into(), deferred: 1 }),
    }
}

/// The automatic backups (docs/dictation.md §4.6.1): a folder of the user's with this computer's
/// weekly backup in it (its tag in the name, user decision D23), the failure of the one before an
/// update, and its notice on home.
/// A 试识别 that recognised and cleaned up the newest kept recording (docs/dictation.md §30.5).
fn trial_result() -> TrialResult {
    TrialResult {
        recording: uuid(RECORDING_ID),
        recorded_at_ms: AT_MS - 120_000,
        duration_ms: 4_200,
        text: "Voltip 的试识别。".into(),
        raw_text: "沃提普的试识别".into(),
        asr_provider: ProviderId::Custom,
        asr_model: "whisper-1".into(),
        asr_fallback: None,
        asr_ms: 640,
        glossary_sent: true,
        refined: true,
        refine_provider: Some(ProviderId::Custom),
        refine_model: Some("gpt-4o-mini".into()),
        refine_ms: Some(820),
        refine_failure: None,
        live_inject: false,
        elapsed_ms: 1_530,
    }
}

fn auto_backup() -> AutoBackupView {
    let failure = AutoBackupFailure { kind: AutoKind::Update, at_ms: AT_MS - 60_000, detail: "Access is denied. (os error 5)".into() };
    let device = voltip_core::backup::auto::device_tag(&DESKTOP_KEY);
    AutoBackupView {
        available: true,
        last: Some(AutoBackupFile { name: format!("voltip-auto-20261030-152000-weekly-{device}.voltip-backup"), at_ms: AT_MS, kind: AutoKind::Weekly }),
        device,
        folder: "D:\\同步盘\\Voltip 备份".into(),
        default_folder: "C:\\Users\\me\\AppData\\Roaming\\voltip\\Voltip\\data\\backups".into(),
        custom: true,
        failure: Some(failure.clone()),
        notice: Some(failure),
    }
}

/// A fully populated state: every `Option` is `Some`, so the TypeScript schema sees each key.
fn full_state() -> UiState {
    UiState {
        app_version: "0.3.0".into(),
        identity: Some(desktop_identity()),
        settings: settings(),
        secret_backend: "memory".into(),
        relay: RelayStatus {
            endpoint: Some(RELAY_URL.into()),
            source: RelaySource::User,
            state: ConnectionState::Connected,
            attempts: RELAY_ATTEMPTS,
            last_failure: None,
        },
        pairing: verification_snapshot(),
        devices: devices(),
        hotkey: HotkeyStatus {
            registered: Some("Ctrl+Alt+Space".into()),
            error: None,
            pressed: false,
            capturing: false,
            capture_hook: false,
            captured: None,
            backend: "global-shortcut · Windows · RegisterHotKey".into(),
            edit_registered: Some("Ctrl+Alt+E".into()),
            edit_error: None,
            copy_last_registered: Some("Ctrl+Shift+V".into()),
            copy_last_error: None,
            learn_registered: Some("Ctrl+Alt+L".into()),
            learn_error: None,
            // docs/dictation.md §36: the home key.
            home_registered: Some("Ctrl+Alt+H".into()),
            home_error: None,
            // docs/dictation.md §39.4: the chords of the translation and the question.
            translate_registered: Some("Ctrl+Alt+Y".into()),
            translate_error: None,
            ask_registered: Some("Ctrl+Alt+Q".into()),
            ask_error: None,
            translate_selection_registered: Some("Ctrl+Alt+U".into()),
            translate_selection_error: None,
            combos_error: None,
            capabilities: capabilities(true, true),
            solo_registered: Some(SoloKey::RightCtrl),
            solo_error: None,
            solo_loss: None,
            solo_pressed: false,
            solo_recovered_at: None,
            cancel_key_active: true,
        },
        presets: custom_presets(),
        dictation: DictationStatus {
            phase: done_phase(),
            session: 7,
            context: Some(take_context()),
            kind: TakeKind::Dictation,
            remote: Some("Pixel 8".into()),
            preset: None,
            source: None,
            segments: None,
            // docs/dictation.md §26: a take recognising a kept recording again.
            recording: Some(uuid(RECORDING_ID)),
            retake: true,
            has_selection: false,
            undecided: false,
        },
        history_recent: history_entries(),
        audio_cache: audio_cache(),
        imports: imports_view(),
        auto_backup: auto_backup(),
        recognition_trial: Some(TrialView::Done(Box::new(trial_result()))),
        // More entries than the recent ones: the rest are read through the queries.
        history_total: 312,
        engines: engine_status(),
        update: UpdateStatus::Available {
            version: "2.1.0".into(),
            current: "0.0.1".into(),
            notes: Some("修复听写热键冲突".into()),
            date: Some("2026-09-25T08:00:00Z".into()),
        },
        models: models_installed_and_downloading(),
        models_location: models_location(),
        dictionary_profiles: Some(catalog()),
        dictionary: dictionary(),
        rules: rules(),
        vocabulary_ignored: ignored_pairs(),
        learn_notice: Some(LearnNotice {
            id: 3,
            outcome: LearnOutcome::Learned {
                pairs: vec![SuggestionPick { heard: "Quinn for".into(), polished: "Qwen 4".into(), history_id: uuid(HISTORY_ID) }],
                safe: true,
            },
            shown: true,
            accepted: None,
            undone: None,
        }),
        scenes: scenes(),
        phone_take: Some(PhoneTakeView {
            device: DESKTOP_KEY.to_hex(),
            take: 3,
            started_at: TRUSTED_AT * 1000,
            state: PhoneTakeState::Done { text: "把 fetchUser 改成 async".into(), pasted: true },
            // docs/dictation.md §20.1: the take went out as Opus.
            opus: true,
        }),
        sent_texts: sent_texts(),
        hardware: hardware_status(),
        connectivity: ConnectivityStatus { running: false, report: Some(connectivity_report()) },
        mirrors: mirror_views(),
        phone_outbox_too_large: vec![uuid(HISTORY_ID)],
        // docs/dictation.md §23.6: the app's local speech service, running.
        serve: ServeStatus { available: true, phase: ServePhase::Running, address: Some("http://127.0.0.1:47840/v1".into()), error: None },
        // docs/dictation.md §24: the proxy's password saved, and the system's proxy.
        network: NetworkStatus { proxy_password: true, system_proxy: Some("http://127.0.0.1:7890".into()) },
        // docs/dictation.md §36: the token saved, the names of the last sync that worked, and why
        // the one after it failed.
        home: HomeStatus { token_saved: true, names_count: 42, synced_at_ms: Some(AT_MS), error: Some(HomeFailure::Unreachable) },
        // docs/dictation.md §25: the MCP service running, with its clients and activity.
        mcp: mcp_status(),
        // docs/dictation.md §3.6: the built-in clean-up service turned a take down.
        refine_notice: Some(RefineNotice { failure: RefineFailure::RateLimited, at_ms: 1_727_400_000_000 }),
        // docs/dictation.md §3.19: the notice of a build whose built-in clean-up stopped, with the
        // scenes that turn clean-up on by themselves.
        refine_retired: Some(RefineRetired { scenes: 1 }),
        // The other half of §3.19: a build that carries the clean-up says when it closes, and
        // reminds a user who has not been told.
        refine_closing: Some(RefineClosing { closes_on: voltip_core::closing::REFINE_CLOSES_ON.into(), due: false, reminder: Some(ClosingReminder::Dialog) }),
        // docs/dictation.md §40: an upgrade introduced to what came since the version before, its
        // Star page opened already.
        prompts: Some(PromptsView {
            whats_new: Some(WhatsNewDue { since: voltip_core::prompts::WHATS_NEW_BASELINE.into(), running: "0.4.2".into() }),
            star: None,
            wechat: false,
            stats: PromptStats { days: 3, takes: 12, saved_ms: 91_200 },
            star_opened: true,
            wechat_followed: false,
        }),
        // docs/dictation.md §39.5: this computer's recommended keys are not all in force.
        recommended_keys: false,
        // docs/dictation.md §27: the built-in service's day and this device's record.
        usage: usage_view(),
    }
}

/// The built-in service in its limit phase, this device's last days, and every part of today's
/// record (docs/dictation.md §27).
fn usage_view() -> voltip_core::usage::UsageView {
    use voltip_core::usage::{
        AsrQuota, LedgerView, OriginUse, ProviderUse, PurposeUse, QuotaBasis, QuotaMode, QuotaReport, RefineQuota, UsageDayView, UsageNotice, UsageOrigin,
        UsagePurpose, UsageView,
    };
    UsageView {
        builtin: true,
        builtin_refine: true,
        quota: Some(QuotaReport {
            mode: QuotaMode::Limit,
            basis: QuotaBasis::Device,
            day: "2026-10-27".into(),
            reset_at: 1_793_116_800,
            asr: AsrQuota { used_seconds: 1_380, limit_seconds: Some(3_600) },
            refine: RefineQuota { used: 72, limit: Some(100), closed: None },
        }),
        reported_at: Some(1_793_080_000_000),
        unavailable: false,
        record: LedgerView {
            days: vec![
                UsageDayView { day: "2026-10-26".into(), asr_seconds: 2_400, refine: 88 },
                UsageDayView { day: "2026-10-27".into(), asr_seconds: 1_380, refine: 72 },
            ],
            asr_origins: vec![
                OriginUse { origin: UsageOrigin::ThisDevice, seconds: 1_080 },
                OriginUse { origin: UsageOrigin::Phone { name: "Pixel 8".into() }, seconds: 300 },
                OriginUse { origin: UsageOrigin::Retake, seconds: 0 },
                OriginUse { origin: UsageOrigin::Serve, seconds: 0 },
            ],
            refine_purposes: vec![PurposeUse { purpose: UsagePurpose::Refine, count: 60 }, PurposeUse { purpose: UsagePurpose::Edit, count: 12 }],
            others: vec![
                ProviderUse { provider: ProviderId::Local, service: ServiceKind::Asr, model: Some("qwen3-asr-0.6b".into()), amount: 7_800 },
                ProviderUse { provider: ProviderId::Openai, service: ServiceKind::Llm, model: None, amount: 3 },
            ],
            others_today: vec![ProviderUse { provider: ProviderId::Local, service: ServiceKind::Asr, model: Some("qwen3-asr-0.6b".into()), amount: 420 }],
            dismissed: vec![UsageNotice::AsrNear],
        },
    }
}

/// A machine with a discrete and an integrated GPU (docs/dictation.md §10.6).
fn hardware_status() -> HardwareStatus {
    HardwareStatus {
        cpu_threads: 16,
        gpus: vec![
            GpuDevice { name: "Vulkan0".into(), description: "NVIDIA L40S".into(), kind: "vulkan".into(), memory_mb: 46_068, integrated: false },
            GpuDevice { name: "Vulkan1".into(), description: "Intel(R) UHD Graphics 770".into(), kind: "vulkan".into(), memory_mb: 0, integrated: true },
        ],
    }
}

/// Stable tag for each variant; an exhaustive `match` so a new variant breaks this test at compile time.
fn event_tag(event: &UiEvent) -> &'static str {
    match event {
        UiEvent::State(_) => "state",
        UiEvent::Identity(_) => "identity",
        UiEvent::Settings(_) => "settings",
        UiEvent::Relay(_) => "relay",
        UiEvent::Pairing(_) => "pairing",
        UiEvent::Devices { .. } => "devices",
        UiEvent::Trusted(_) => "trusted",
        UiEvent::Unpaired(_) => "unpaired",
        UiEvent::IdentityChanged { .. } => "identity_changed",
        UiEvent::Message { .. } => "message",
        UiEvent::Error { .. } => "error",
        UiEvent::Hotkey(_) => "hotkey",
        UiEvent::Dictation(_) => "dictation",
        UiEvent::History { .. } => "history",
        UiEvent::Engines(_) => "engines",
        UiEvent::Models { .. } => "models",
        UiEvent::ModelsLocation(_) => "models_location",
        UiEvent::Update(_) => "update",
        UiEvent::Dictionary { .. } => "dictionary",
        UiEvent::Rules { .. } => "rules",
        UiEvent::VocabularyIgnored { .. } => "vocabulary_ignored",
        UiEvent::LearnNotice { .. } => "learn_notice",
        UiEvent::Scenes { .. } => "scenes",
        UiEvent::Presets { .. } => "presets",
        UiEvent::PresetTry { .. } => "preset_try",
        UiEvent::HistoryProcess { .. } => "history_process",
        UiEvent::AudioCache(_) => "audio_cache",
        UiEvent::Imports(_) => "imports",
        UiEvent::AutoBackup(_) => "auto_backup",
        UiEvent::RecognitionTrial { .. } => "recognition_trial",
        UiEvent::ProviderProbe(_) => "provider_probe",
        UiEvent::PhoneTake { .. } => "phone_take",
        UiEvent::SentTexts { .. } => "sent_texts",
        UiEvent::Hardware(_) => "hardware",
        UiEvent::Connectivity(_) => "connectivity",
        UiEvent::Serve(_) => "serve",
        UiEvent::Network(_) => "network",
        UiEvent::Home(_) => "home",
        UiEvent::HomeProbe(_) => "home_probe",
        UiEvent::Mcp(_) => "mcp",
        UiEvent::PasteResult { .. } => "paste_result",
        UiEvent::Mirrors { .. } => "mirrors",
        UiEvent::PhoneOutbox { .. } => "phone_outbox",
        UiEvent::RefineNotice { .. } => "refine_notice",
        UiEvent::RefineRetired { .. } => "refine_retired",
        UiEvent::RefineClosing { .. } => "refine_closing",
        UiEvent::Prompts { .. } => "prompts",
        UiEvent::RecommendedKeys { .. } => "recommended_keys",
        UiEvent::Usage(_) => "usage",
    }
}

const ALL_EVENT_TAGS: [&str; 40] = [
    "state",
    "identity",
    "settings",
    "relay",
    "pairing",
    "devices",
    "trusted",
    "identity_changed",
    "message",
    "error",
    "hotkey",
    "dictation",
    "history",
    "engines",
    "models",
    "update",
    "dictionary",
    "rules",
    "scenes",
    "presets",
    "preset_try",
    "provider_probe",
    "phone_take",
    "hardware",
    "paste_result",
    "mirrors",
    "phone_outbox",
    "refine_notice",
    "refine_retired",
    "refine_closing",
    "prompts",
    "network",
    "mcp",
    "usage",
    "imports",
    "auto_backup",
    "recognition_trial",
    // docs/dictation.md §36.
    "home",
    "home_probe",
    // docs/dictation.md §39.5.
    "recommended_keys",
];

/// The computer's settings as a phone shows them (docs/dictation.md §20.8): every `Option` set.
fn mirror_profile() -> voltip_core::sync::Profile {
    voltip_core::sync::Profile {
        locale: Locale::System,
        theme: ThemeId::Dark,
        follow_system_theme: true,
        asr_provider: ProviderId::Builtin,
        asr_model: "Qwen/Qwen3-ASR-1.7B".into(),
        local_model: Some(QWEN_ID.into()),
        refine_enabled: true,
        llm_provider: Some(ProviderId::Builtin),
        refine_model: "qwen/qwen3.8-27b".into(),
        refine_issue: Some(voltip_core::EngineIssue::KeyMissing),
        preset: PresetId::Custom(uuid(PRESET_ID)),
        presets: custom_presets(),
        dictionary: dictionary(),
        rules: rules(),
        scenes: scenes(),
    }
}

/// A phone's copies (docs/dictation.md §20.8): one computer in every state.
fn mirror_views() -> Vec<voltip_core::sync::MirrorView> {
    use voltip_core::sync::{MirrorSyncState, MirrorView};
    let view = |name: &str, state, entries, synced: bool| MirrorView {
        desktop: DESKTOP_KEY.to_hex(),
        name: name.into(),
        state,
        entries,
        synced_at_ms: synced.then_some(AT_MS),
        profile: synced.then(|| mirror_profile().without_lists()),
    };
    vec![
        view("MacBook Pro", MirrorSyncState::Syncing, 1200, true),
        view("Surface", MirrorSyncState::UpToDate, 312, true),
        view("Studio", MirrorSyncState::Offline, 87, true),
        view("Office", MirrorSyncState::Revoked, 0, false),
        view("Old Desk", MirrorSyncState::NeedsUpgrade, 0, false),
        view("Sixth", MirrorSyncState::Limit, 0, false),
    ]
}

/// The phone's list (docs/dictation.md §20.6): one text in every state.
fn sent_texts() -> Vec<SentText> {
    let text = |id: u32, body: &str, source, state| SentText {
        id,
        device: DESKTOP_KEY.to_hex(),
        device_name: "MacBook Pro".into(),
        body: body.into(),
        source,
        sent_at: TRUSTED_AT * 1000 + u64::from(id),
        state,
    };
    vec![
        text(5, "https://example.test/a", PhoneTextSource::Clipboard, SentTextState::Sending),
        text(4, "会议改到三点", PhoneTextSource::Typed, SentTextState::Queued),
        text(3, "收到", PhoneTextSource::Typed, SentTextState::Delivered { pasted: true }),
        text(2, "地址在群里", PhoneTextSource::Clipboard, SentTextState::Delivered { pasted: false }),
        text(1, "晚点回电", PhoneTextSource::Typed, SentTextState::Failed { code: SentTextFailure::NoAnswer, message: "电脑没有回应".into() }),
    ]
}

/// A phone take to the desktop in `state`, through the fold.
fn phone_take_event(state: PhoneTakeState) -> UiEvent {
    UiState::default().apply(voltip_core::CoreEvent::PhoneTake(Some(PhoneTakeView {
        device: DESKTOP_KEY.to_hex(),
        take: 3,
        started_at: TRUSTED_AT * 1000,
        opus: matches!(state, PhoneTakeState::Listening | PhoneTakeState::Processing),
        state,
    })))
}

/// Built through the fold, like `devices_event`.
fn history_event(entries: Vec<HistoryEntry>) -> UiEvent {
    let total = u32::try_from(entries.len()).unwrap();
    UiState::default().apply(voltip_core::CoreEvent::History { recent: entries, total })
}

/// Built through the fold so this test does not name the variant's shape (`UiEvent::Devices` must
/// be a struct variant for serde's internal tagging to accept the list; see `ui.rs`).
fn devices_event(list: Vec<DeviceView>) -> UiEvent {
    UiState::default().apply(voltip_core::CoreEvent::Devices(list))
}

/// Same for the model library (a list, hence a struct variant).
fn models_event(list: Vec<ModelState>) -> UiEvent {
    UiState::default().apply(voltip_core::CoreEvent::Models(list))
}

/// Same for the dictionary and the rules (docs/dictation.md §16.4).
/// A shown learn notice with `outcome` (docs/dictation.md §35).
fn learn_notice(outcome: LearnOutcome) -> UiEvent {
    UiEvent::LearnNotice { notice: Some(LearnNotice { id: 5, outcome, shown: true, accepted: None, undone: None }) }
}

fn catalog() -> voltip_core::vocabulary::DictionaryCatalog {
    use voltip_core::vocabulary::{DictionaryCatalog, DictionaryTarget, ProfileSummary};
    DictionaryCatalog {
        target: DictionaryTarget { id: uuid(DICT_ID), revision: uuid(HISTORY_ID) },
        additional_ids: vec![],
        profiles: vec![
            ProfileSummary { id: uuid::Uuid::nil(), name: None, count: 0 },
            ProfileSummary { id: uuid(DICT_ID), name: Some("Studio".into()), count: 3 },
        ],
        recording: None,
    }
}

fn dictionary_event(list: Vec<DictionaryEntry>) -> UiEvent {
    if list.is_empty() {
        UiState::default().apply(voltip_core::CoreEvent::Dictionary(list))
    } else {
        UiState::default().apply(voltip_core::CoreEvent::DictionaryProfiled(list, catalog()))
    }
}

fn rules_event(list: Vec<ReplacementRule>) -> UiEvent {
    UiState::default().apply(voltip_core::CoreEvent::Rules(list))
}

/// Same for the scenes (docs/dictation.md §18.6).
fn scenes_event(list: Vec<Scene>) -> UiEvent {
    UiState::default().apply(voltip_core::CoreEvent::Scenes(list))
}

/// Same for the custom presets (docs/dictation.md §21).
fn presets_event(list: Vec<CustomPreset>) -> UiEvent {
    UiState::default().apply(voltip_core::CoreEvent::Presets(list))
}

/// One value per `UiEvent` variant, plus the shapes the TypeScript union has to discriminate
/// (`devices` with every connection kind, a failed pairing, a minimal default state).
fn all_events() -> Vec<UiEvent> {
    let mut events = vec![
        UiEvent::State(Box::default()),
        UiEvent::Mirrors { mirrors: mirror_views() },
        UiEvent::PhoneOutbox { too_large: vec![uuid(HISTORY_ID)] },
        UiEvent::RefineNotice { notice: Some(RefineNotice { failure: RefineFailure::Quota, at_ms: 1_727_400_000_000 }) },
        UiEvent::RefineNotice { notice: None },
        UiEvent::RefineRetired { notice: Some(RefineRetired { scenes: 0 }) },
        UiEvent::RefineRetired { notice: None },
        UiEvent::RefineClosing {
            closing: Some(RefineClosing { closes_on: voltip_core::closing::REFINE_CLOSES_ON.into(), due: true, reminder: Some(ClosingReminder::Card) }),
        },
        UiEvent::RefineClosing { closing: Some(RefineClosing { closes_on: voltip_core::closing::REFINE_CLOSES_ON.into(), due: false, reminder: None }) },
        UiEvent::RefineClosing { closing: None },
        // docs/dictation.md §40: nothing due; then a Star invitation after a while of use, with
        // the account's card due behind it.
        UiEvent::Prompts { prompts: PromptsView::default() },
        UiEvent::Prompts {
            prompts: PromptsView {
                whats_new: None,
                star: Some(StarMoment::LongUse),
                wechat: true,
                stats: PromptStats { days: 7, takes: 30, saved_ms: 1_368_000 },
                star_opened: false,
                wechat_followed: false,
            },
        },
        UiEvent::RecommendedKeys { in_force: true },
        UiEvent::Usage(usage_view()),
        // A build without the built-in service: nothing reported, nothing recorded.
        UiEvent::Usage(voltip_core::usage::UsageView::default()),
        UiEvent::Identity(desktop_identity()),
        UiEvent::Settings(Box::new(settings())),
        UiEvent::Relay(RelayStatus {
            endpoint: Some(RELAY_URL.into()),
            source: RelaySource::User,
            state: ConnectionState::Reconnecting,
            attempts: RELAY_ATTEMPTS,
            // A relay the user typed in keeps the transport's words; the build's own only its kind.
            last_failure: Some(RelayFailure { kind: FailureKind::Timeout, detail: Some("connect timed out after 8s".into()), min_version: None, at: AT_MS }),
        }),
        // The build's own relay: connected, and never named.
        UiEvent::Relay(RelayStatus { endpoint: None, source: RelaySource::Builtin, state: ConnectionState::Connected, attempts: 0, last_failure: None }),
        // Below the build's own relay's minimum: the version to update to, still without the host.
        UiEvent::Relay(RelayStatus {
            endpoint: None,
            source: RelaySource::Builtin,
            state: ConnectionState::Reconnecting,
            attempts: 1,
            last_failure: Some(RelayFailure { kind: FailureKind::TooOld, detail: None, min_version: Some("0.2.0".into()), at: AT_MS }),
        }),
        UiEvent::Pairing(verification_snapshot()),
        UiEvent::Pairing(Snapshot { state: PairingState::Failed { reason: FailureReason::Relay { code: RelayErrorCode::SessionExpired } }, ..idle_snapshot() }),
        UiEvent::Pairing(Snapshot { state: PairingState::Failed { reason: FailureReason::Timeout }, ..idle_snapshot() }),
        devices_event(vec![
            DeviceView { device: phone_device(), connection: DeviceConnection::Offline },
            DeviceView { device: tablet_device(), connection: DeviceConnection::Connecting },
            DeviceView { device: phone_device(), connection: DeviceConnection::Online },
            DeviceView { device: tablet_device(), connection: DeviceConnection::IdentityChanged { presented_fingerprint: DESKTOP_KEY.fingerprint() } },
        ]),
        devices_event(Vec::new()),
        UiEvent::Trusted(phone_device()),
        UiEvent::Unpaired(phone_device()),
        UiEvent::IdentityChanged { previous: phone_device(), presented_fingerprint: TABLET_KEY.fingerprint() },
        UiEvent::Message { from: PHONE_KEY.to_hex(), body: "把 fetchUser 改成 async".into() },
        UiEvent::Error { message: "relay refused: session_expired".into(), switch_refused: None },
        UiEvent::Hotkey(Box::new(HotkeyStatus {
            registered: Some("Ctrl+Alt+Space".into()),
            error: None,
            pressed: true,
            capturing: false,
            capture_hook: false,
            captured: None,
            backend: "global-shortcut · Windows · RegisterHotKey".into(),
            edit_registered: Some("Ctrl+Alt+E".into()),
            edit_error: None,
            copy_last_registered: Some("Ctrl+Shift+V".into()),
            copy_last_error: None,
            learn_registered: None,
            learn_error: None,
            // docs/dictation.md §36: the home chord.
            home_registered: Some("Ctrl+Alt+H".into()),
            home_error: None,
            // docs/dictation.md §39.4: the chords of the translation and the question.
            translate_registered: Some("Ctrl+Alt+Y".into()),
            translate_error: None,
            ask_registered: Some("Ctrl+Alt+Q".into()),
            ask_error: None,
            translate_selection_registered: Some("Ctrl+Alt+U".into()),
            translate_selection_error: None,
            combos_error: None,
            capabilities: capabilities(true, true),
            solo_registered: Some(SoloKey::MouseBack),
            solo_error: None,
            solo_loss: None,
            solo_pressed: true,
            solo_recovered_at: Some(AT_MS),
            cancel_key_active: true,
        })),
        UiEvent::Hotkey(Box::new(HotkeyStatus {
            registered: None,
            error: Some("Ctrl+Alt+Space 注册失败：already registered".into()),
            pressed: false,
            capturing: false,
            capture_hook: false,
            captured: None,
            backend: "global-shortcut · Linux · XWayland".into(),
            edit_registered: None,
            edit_error: Some("Ctrl+Alt+E 注册失败：already registered".into()),
            copy_last_registered: None,
            copy_last_error: Some("Ctrl+Shift+V 注册失败：already registered".into()),
            learn_registered: None,
            learn_error: Some("Ctrl+Alt+L 与另一个快捷键相同，未生效".into()),
            home_registered: None,
            home_error: Some("Ctrl+Alt+H 与另一个快捷键相同，未生效".into()),
            translate_registered: None,
            translate_error: Some("Ctrl+Alt+Y 注册失败：already registered".into()),
            ask_registered: None,
            ask_error: Some("Ctrl+Alt+Q 与另一个快捷键相同，未生效".into()),
            translate_selection_registered: None,
            translate_selection_error: Some("Ctrl+Alt+U 注册失败：already registered".into()),
            // A second key was chosen where none can be watched.
            combos_error: Some("此设备不支持主键加第二键".into()),
            capabilities: capabilities(true, false),
            solo_registered: Some(SoloKey::RightAlt),
            solo_error: None,
            // The X connection went away; the hook reconnects (docs/dictation.md §29).
            solo_loss: Some(SoloLoss::Display),
            solo_pressed: false,
            solo_recovered_at: None,
            cancel_key_active: true,
        })),
        UiEvent::Hotkey(Box::new(HotkeyStatus {
            registered: None,
            error: Some("Ctrl+Alt+Space 未能生效：纯 Wayland 会话不允许应用设置全局快捷键".into()),
            pressed: false,
            capturing: false,
            capture_hook: false,
            captured: None,
            backend: "global-shortcut · Linux · Wayland".into(),
            edit_registered: None,
            edit_error: None,
            copy_last_registered: None,
            copy_last_error: None,
            learn_registered: None,
            learn_error: None,
            home_registered: None,
            // Pure Wayland: the compositor shortcut runs `--home-toggle` instead (docs/dictation.md §36).
            home_error: Some(
                "Ctrl+Alt+H 未能生效：纯 Wayland 会话不允许应用设置全局快捷键。请在系统设置的自定义快捷键里把 Ctrl+Alt+H 绑定到命令 `voltip-desktop --home-toggle`".into(),
            ),
            translate_registered: None,
            translate_error: Some("Ctrl+Alt+Y 未能生效：纯 Wayland 会话不允许应用设置全局快捷键".into()),
            ask_registered: None,
            ask_error: None,
            translate_selection_registered: None,
            translate_selection_error: None,
            combos_error: None,
            capabilities: capabilities(false, false),
            solo_registered: None,
            solo_error: Some("右 Ctrl 无法单独触发：纯 Wayland 会话不允许应用监听全局按键".into()),
            solo_loss: None,
            solo_pressed: false,
            solo_recovered_at: None,
            cancel_key_active: true,
        })),
        // The recorder (docs/dictation.md §39.9): everything is off while it listens, and the input
        // hook says which of the three kinds of keys it heard.
        recorded(None),
        recorded(Some(CapturedKeys::Solo { key: SoloKey::RightAlt })),
        recorded(Some(CapturedKeys::SoloCombo { key: SoloKey::RightAlt, combo: SoloCombo::Space })),
        recorded(Some(CapturedKeys::Chord { hotkey: "Ctrl+Alt+Comma".into() })),
        // Every dictation phase the pill and the home page discriminate on. `listening` in its three
        // shapes (device opening; ready with the live preview; preview degraded), `processing` with
        // and without the carried-over preview (docs/dictation.md §11).
        UiEvent::Dictation(DictationStatus {
            phase: DictationPhase::Idle,
            session: 6,
            context: None,
            kind: TakeKind::Dictation,
            remote: None,
            preset: None,
            source: None,
            segments: None,
            recording: None,
            retake: false,
            has_selection: false,
            undecided: false,
        }),
        UiEvent::Dictation(DictationStatus {
            phase: DictationPhase::Listening { started_at: AT_MS, ready: false, live: None, locked: false },
            session: 7,
            context: None,
            kind: TakeKind::Dictation,
            remote: None,
            preset: None,
            source: None,
            segments: None,
            recording: None,
            retake: false,
            has_selection: false,
            undecided: false,
        }),
        // docs/dictation.md §22: a long take from the microphone and the computer's sound, past its
        // first two minutes, with segments recognised as it goes.
        UiEvent::Dictation(DictationStatus {
            phase: DictationPhase::Listening { started_at: AT_MS + 180, ready: true, live: Some(live_text()), locked: false },
            session: 7,
            context: None,
            kind: TakeKind::Dictation,
            remote: None,
            preset: None,
            source: Some(voltip_core::RecordingSource::Mixed),
            segments: Some(voltip_core::dictation::SegmentProgress { done: 5, total: 6 }),
            recording: None,
            retake: false,
            has_selection: false,
            undecided: false,
        }),
        UiEvent::Dictation(DictationStatus {
            phase: DictationPhase::Listening {
                started_at: AT_MS + 180,
                ready: true,
                live: Some(LiveText { degraded: Some("live tap overrun: the decoder fell behind the microphone".into()), ..live_text() }),
                locked: false,
            },
            session: 7,
            context: None,
            kind: TakeKind::Dictation,
            remote: None,
            preset: None,
            source: None,
            segments: None,
            recording: None,
            retake: false,
            has_selection: false,
            undecided: false,
        }),
        // `hold_or_toggle` locked by a short press (docs/dictation.md §13): the pill shows a lock.
        UiEvent::Dictation(DictationStatus {
            phase: DictationPhase::Listening { started_at: AT_MS + 180, ready: true, live: None, locked: true },
            session: 7,
            context: None,
            kind: TakeKind::Dictation,
            remote: None,
            preset: None,
            source: None,
            segments: None,
            recording: None,
            retake: false,
            has_selection: false,
            undecided: false,
        }),
        // `live_inject` (docs/dictation.md §12): the first committed sentence is already pasted.
        UiEvent::Dictation(DictationStatus {
            // A realtime model's words (docs/dictation.md §11.10), tagged with its provider.
            phase: DictationPhase::Listening {
                started_at: AT_MS + 180,
                ready: true,
                live: Some(LiveText { injected: 1, source: Some(LiveSource::Stream), provider: Some(ProviderId::Aliyun), ..live_text() }),
                locked: false,
            },
            session: 7,
            context: None,
            kind: TakeKind::Dictation,
            remote: None,
            preset: None,
            source: None,
            segments: None,
            recording: None,
            retake: false,
            has_selection: false,
            undecided: false,
        }),
        // The streaming modes wait for the flush first (§12 `finalizing`).
        UiEvent::Dictation(DictationStatus {
            phase: DictationPhase::Processing {
                stage: ProcessingStage::Finalizing,
                started_at: AT_MS + 3200,
                stage_started_at: AT_MS + 3200,
                preview: Some(live_text().preview()),
            },
            session: 7,
            context: None,
            kind: TakeKind::Dictation,
            remote: None,
            preset: None,
            source: None,
            segments: None,
            recording: None,
            retake: false,
            has_selection: false,
            undecided: false,
        }),
        UiEvent::Dictation(DictationStatus {
            phase: DictationPhase::Processing {
                stage: ProcessingStage::Transcribing,
                started_at: AT_MS + 3200,
                stage_started_at: AT_MS + 3200,
                preview: Some(live_text().preview()),
            },
            session: 7,
            context: None,
            kind: TakeKind::Dictation,
            remote: None,
            preset: None,
            source: None,
            segments: None,
            recording: None,
            retake: false,
            has_selection: false,
            undecided: false,
        }),
        UiEvent::Dictation(DictationStatus {
            phase: DictationPhase::Processing { stage: ProcessingStage::Transcribing, started_at: AT_MS + 3200, stage_started_at: AT_MS + 3200, preview: None },
            session: 7,
            context: None,
            kind: TakeKind::Dictation,
            remote: None,
            preset: None,
            source: None,
            segments: None,
            recording: None,
            retake: false,
            has_selection: false,
            undecided: false,
        }),
        UiEvent::Dictation(DictationStatus {
            phase: DictationPhase::Processing {
                stage: ProcessingStage::Refining,
                started_at: AT_MS + 3200,
                stage_started_at: AT_MS + 4100,
                preview: Some(live_text().preview()),
            },
            session: 7,
            context: None,
            kind: TakeKind::Dictation,
            remote: None,
            // docs/dictation.md §21: the pill names the preset while refining.
            preset: Some(PresetRef { id: PresetId::Custom(uuid(PRESET_ID)), name: "周报".into() }),
            source: None,
            segments: None,
            recording: None,
            retake: false,
            has_selection: false,
            undecided: false,
        }),
        UiEvent::Dictation(DictationStatus {
            phase: DictationPhase::Processing { stage: ProcessingStage::Inserting, started_at: AT_MS + 3200, stage_started_at: AT_MS + 3200, preview: None },
            session: 7,
            context: None,
            kind: TakeKind::Dictation,
            remote: None,
            preset: None,
            source: None,
            segments: None,
            recording: None,
            retake: false,
            has_selection: false,
            undecided: false,
        }),
        UiEvent::Dictation(DictationStatus {
            phase: done_phase(),
            session: 7,
            context: None,
            kind: TakeKind::Dictation,
            remote: None,
            preset: None,
            source: None,
            segments: None,
            recording: None,
            retake: false,
            has_selection: false,
            undecided: false,
        }),
        UiEvent::Dictation(DictationStatus {
            phase: DictationPhase::Done {
                text: RAW_TEXT.into(),
                raw_text: RAW_TEXT.into(),
                chars: RAW_TEXT.chars().count(),
                via: Via::Clipboard,
                refined: false,
                duration_ms: 3200,
                asr_ms: 640,
                refine_ms: None,
                refine_failure: Some(RefineFailure::RateLimited),
                refine_error: Some("请求过于频繁：refine service rate limited (retry after 355000 ms)".into()),
                mode: OutputMode::WholeTake,
                segments: None,
                live_error: None,
                // docs/dictation.md §14.3: another window came to the front, so the text was copied.
                clipboard_code: Some(ClipboardCode::TargetChanged),
                check: None,
                timing: None,
                rest: None,
            },
            session: 8,
            context: None,
            kind: TakeKind::Dictation,
            remote: None,
            preset: None,
            source: None,
            segments: None,
            recording: None,
            retake: false,
            has_selection: false,
            undecided: false,
        }),
        // docs/dictation.md §14.9: the system did not allow the paste (GNOME's 远程桌面 window
        // cancelled), so the text was copied — the 未获准远程交互 card.
        UiEvent::Dictation(DictationStatus {
            phase: DictationPhase::Done {
                text: RAW_TEXT.into(),
                raw_text: RAW_TEXT.into(),
                chars: RAW_TEXT.chars().count(),
                via: Via::Clipboard,
                refined: false,
                duration_ms: 3200,
                asr_ms: 640,
                refine_ms: None,
                refine_failure: None,
                refine_error: None,
                mode: OutputMode::WholeTake,
                segments: None,
                live_error: None,
                clipboard_code: Some(ClipboardCode::RemoteDenied),
                check: None,
                timing: None,
                rest: None,
            },
            session: 8,
            context: None,
            kind: TakeKind::Dictation,
            remote: None,
            preset: None,
            source: None,
            segments: None,
            recording: None,
            retake: false,
            has_selection: false,
            undecided: false,
        }),
        // docs/dictation.md §28: the insert check found the field as it was — the 没有写进去 card.
        UiEvent::Dictation(DictationStatus {
            phase: DictationPhase::Done {
                text: RAW_TEXT.into(),
                raw_text: RAW_TEXT.into(),
                chars: RAW_TEXT.chars().count(),
                via: Via::Paste,
                refined: false,
                duration_ms: 3200,
                asr_ms: 640,
                refine_ms: None,
                refine_failure: None,
                refine_error: None,
                mode: OutputMode::WholeTake,
                segments: None,
                live_error: None,
                clipboard_code: None,
                check: Some(InsertCheck::NotWritten),
                timing: None,
                rest: None,
            },
            session: 9,
            context: None,
            kind: TakeKind::Dictation,
            remote: None,
            preset: None,
            source: None,
            segments: None,
            recording: None,
            retake: false,
            has_selection: false,
            undecided: false,
        }),
        // `streaming_final`: the stream's sentences are the text; a streaming mode that fell back to
        // the whole take says why in `live_error` (docs/dictation.md §12).
        UiEvent::Dictation(DictationStatus {
            phase: streamed_done_phase(),
            session: 14,
            context: None,
            kind: TakeKind::Dictation,
            remote: None,
            preset: None,
            source: None,
            segments: None,
            recording: None,
            retake: false,
            has_selection: false,
            undecided: false,
        }),
        UiEvent::Dictation(DictationStatus {
            phase: fallen_back_done_phase(),
            session: 15,
            context: None,
            kind: TakeKind::Dictation,
            remote: None,
            preset: None,
            source: None,
            segments: None,
            recording: None,
            retake: false,
            has_selection: false,
            undecided: false,
        }),
        UiEvent::Dictation(DictationStatus {
            phase: DictationPhase::Failed { code: FailureCode::NoSpeech, message: "没有听到声音".into(), text: None },
            session: 9,
            context: None,
            kind: TakeKind::Dictation,
            remote: None,
            preset: None,
            source: None,
            segments: None,
            recording: None,
            retake: false,
            has_selection: false,
            undecided: false,
        }),
        UiEvent::Dictation(DictationStatus {
            phase: DictationPhase::Failed { code: FailureCode::Inject, message: "inject: 前台窗口拒绝了粘贴".into(), text: Some(REFINED_TEXT.into()) },
            session: 10,
            context: None,
            kind: TakeKind::Dictation,
            remote: None,
            preset: None,
            source: None,
            segments: None,
            recording: None,
            retake: false,
            has_selection: false,
            undecided: false,
        }),
        UiEvent::Dictation(DictationStatus {
            phase: DictationPhase::Failed { code: FailureCode::Asr, message: "asr: 401 unauthorized".into(), text: None },
            session: 12,
            context: None,
            kind: TakeKind::Dictation,
            remote: None,
            preset: None,
            source: None,
            segments: None,
            recording: None,
            retake: false,
            has_selection: false,
            undecided: false,
        }),
        UiEvent::Dictation(DictationStatus {
            phase: DictationPhase::Failed { code: FailureCode::Audio, message: "audio: no input device".into(), text: None },
            session: 13,
            context: None,
            kind: TakeKind::Dictation,
            remote: None,
            preset: None,
            source: None,
            segments: None,
            recording: None,
            retake: false,
            has_selection: false,
            undecided: false,
        }),
        UiEvent::Dictation(DictationStatus {
            phase: DictationPhase::CANCELLED,
            session: 11,
            context: None,
            kind: TakeKind::Dictation,
            remote: None,
            preset: None,
            source: None,
            segments: None,
            recording: None,
            retake: false,
            has_selection: false,
            undecided: false,
        }),
        // `live_inject` cancelled after one sentence was pasted: it stays pasted (§12).
        UiEvent::Dictation(DictationStatus {
            phase: DictationPhase::Cancelled { injected_chars: LIVE_COMMITTED.chars().count() },
            session: 16,
            context: None,
            kind: TakeKind::Dictation,
            remote: None,
            preset: None,
            source: None,
            segments: None,
            recording: None,
            retake: false,
            has_selection: false,
            undecided: false,
        }),
        // docs/dictation.md §18.6: the probe named the app and a scene matched (the pill shows it);
        // an app no scene names carries no `scene`.
        UiEvent::Dictation(DictationStatus {
            phase: DictationPhase::Listening { started_at: AT_MS, ready: false, live: None, locked: false },
            session: 17,
            context: Some(take_context()),
            kind: TakeKind::Dictation,
            remote: None,
            preset: None,
            source: None,
            segments: None,
            recording: None,
            retake: false,
            has_selection: false,
            undecided: false,
        }),
        UiEvent::Dictation(DictationStatus {
            phase: DictationPhase::Processing { stage: ProcessingStage::Transcribing, started_at: AT_MS + 3200, stage_started_at: AT_MS + 3200, preview: None },
            session: 18,
            context: Some(TakeContext { app: AppRef { id: "winword".into(), name: "WINWORD".into() }, scene: None }),
            kind: TakeKind::Dictation,
            remote: None,
            preset: None,
            source: None,
            segments: None,
            recording: None,
            retake: false,
            has_selection: false,
            undecided: false,
        }),
        history_event(history_entries()),
        history_event(vec![live_inject_history_entry()]),
        history_event(vec![HistoryEntry { outcome: Outcome::Failed { reason: "inject: 前台窗口拒绝了粘贴".into() }, ..history_entries().remove(0) }]),
        // docs/dictation.md §4.2: a clipboard fallback with its code.
        history_event(vec![HistoryEntry {
            outcome: Outcome::Clipboard {
                reason: "enigo: the application does not have the permission to simulate input".into(),
                code: Some(ClipboardCode::NoPermission),
            },
            ..history_entries().remove(1)
        }]),
        // docs/dictation.md §22: a long take processed with a preset keeps the result beside its text.
        history_event(vec![HistoryEntry { processed: Some(Box::new(processed_text())), ..history_entries().remove(0) }]),
        // docs/dictation.md §35: the user's correction kept beside the inserted text.
        history_event(vec![HistoryEntry {
            corrected: Some(Box::new(CorrectedText { text: "我在用 Qwen 4 max 做测试".into(), at_ms: AT_MS + 60_000, via: CorrectionVia::Selection })),
            ..history_entries().remove(0)
        }]),
        // docs/dictation.md §22: a long take's text past 5000 characters waits on the clipboard.
        history_event(vec![HistoryEntry {
            outcome: Outcome::Clipboard { reason: voltip_core::dictation::long::TOO_LONG_TO_PASTE.into(), code: Some(ClipboardCode::TooLong) },
            ..history_entries().remove(1)
        }]),
        history_event(Vec::new()),
        UiEvent::Engines(engine_status()),
        UiEvent::Engines(EngineStatus { live_ready: false, live_source: None, preview_source: None, preview_provider: None, ..engine_status_unmarked() }),
        // docs/dictation.md §11.10: a realtime model recognises while its words are hidden, and the
        // local model shows its own.
        UiEvent::Engines(EngineStatus {
            live_source: Some(LiveSource::Stream),
            preview_source: Some(LiveSource::Local),
            preview_provider: None,
            effective_output_mode: OutputMode::StreamingFinal,
            ..engine_status_unmarked()
        }),
        // A streaming output mode in effect (§12): the built-in service recognises the take sentence
        // by sentence and the pill shows its words, naming it.
        UiEvent::Engines(EngineStatus { effective_output_mode: OutputMode::LiveInject, ..engine_status_unmarked() }),
        UiEvent::Engines(EngineStatus::default()),
        // docs/dictation.md §3.19: a build that has the built-in recognition and no built-in
        // clean-up, with the clean-up still set to it and listed once more in the fallback models.
        UiEvent::Engines(engine_status_refine_retired()),
        // Local mode: `asr_host` reads `local`, the token is absent, readiness comes from the library.
        UiEvent::Engines(local_engine_status(true)),
        UiEvent::Engines(local_engine_status(false)),
        // The engines pane's 测试连接 (docs/dictation.md §3.3): a model list, and a refusal.
        UiEvent::ProviderProbe(ProbeReport {
            provider: ProviderId::Groq,
            kind: ServiceKind::Llm,
            outcome: ProbeOutcome::Ok { models: vec!["llama-3.3-70b-versatile".into(), "openai/gpt-oss-20b".into()], latency_ms: 184 },
        }),
        UiEvent::ProviderProbe(ProbeReport {
            provider: ProviderId::Builtin,
            kind: ServiceKind::Asr,
            outcome: ProbeOutcome::Failed { reason: ProbeFailure::HttpStatus, status: Some(502), detail: None },
        }),
        // docs/dictation.md §3.12: what the service said goes with the reason.
        UiEvent::ProviderProbe(ProbeReport {
            provider: ProviderId::Openai,
            kind: ServiceKind::Llm,
            outcome: ProbeOutcome::Failed {
                reason: ProbeFailure::Unauthorized,
                status: None,
                detail: Some("Incorrect API key provided: sk-***. (invalid_api_key)".into()),
            },
        }),
        // What the local engines can run on (§10.6): a CPU-only build and one with GPUs.
        UiEvent::Hardware(HardwareStatus { cpu_threads: 8, gpus: Vec::new() }),
        UiEvent::Hardware(hardware_status()),
        // The phone as microphone (docs/dictation.md §20): every take state the phone shows.
        UiEvent::PhoneTake { take: None },
        phone_take_event(PhoneTakeState::Starting),
        phone_take_event(PhoneTakeState::Listening),
        phone_take_event(PhoneTakeState::Processing),
        phone_take_event(PhoneTakeState::Done { text: "把 fetchUser 改成 async".into(), pasted: true }),
        phone_take_event(PhoneTakeState::Failed { code: PhoneTakeFailure::Busy, message: "正在听写".into(), text: None }),
        phone_take_event(PhoneTakeState::Failed { code: PhoneTakeFailure::Microphone, message: "microphone: 权限被拒绝".into(), text: None }),
        // Recognised on the computer, not inserted (2026-10-13): the text comes along.
        phone_take_event(PhoneTakeState::Failed {
            code: PhoneTakeFailure::Failed,
            message: "inject: keystroke: refused".into(),
            text: Some("把 fetchUser 改成 async".into()),
        }),
        phone_take_event(PhoneTakeState::Cancelled),
        // Text the phone sent (§20.6): the list, empty and full.
        UiEvent::SentTexts { texts: Vec::new() },
        UiEvent::SentTexts { texts: sent_texts() },
        // The connectivity self-check (docs/pairing.md): running, then a report with every probe outcome.
        UiEvent::Connectivity(ConnectivityStatus { running: true, report: None }),
        UiEvent::Connectivity(ConnectivityStatus { running: false, report: Some(connectivity_report()) }),
    ];
    events.extend(failed_connectivity_reports().into_iter().map(|report| UiEvent::Connectivity(ConnectivityStatus { running: false, report: Some(report) })));
    events.extend([
        // docs/dictation.md §23.6: the listener being started, then one that could not start (every
        // key of the status present).
        UiEvent::Serve(ServeStatus { available: true, phase: ServePhase::Starting, address: None, error: None }),
        UiEvent::Serve(ServeStatus {
            available: true,
            phase: ServePhase::Failed,
            address: Some("http://127.0.0.1:47840/v1".into()),
            error: Some("无法监听 127.0.0.1:47840：Address already in use".into()),
        }),
        // docs/dictation.md §24: a password saved and the system's proxy; then neither.
        UiEvent::Network(NetworkStatus { proxy_password: true, system_proxy: Some("socks5h://127.0.0.1:1080".into()) }),
        UiEvent::Network(NetworkStatus::default()),
        // docs/dictation.md §25: the MCP service starting, failing (every key of the status), running
        // with its activity, then off; and the phone, where it is not available.
        UiEvent::Mcp(McpStatus { available: true, phase: ServePhase::Starting, ..McpStatus::default() }),
        UiEvent::Mcp(McpStatus {
            available: true,
            phase: ServePhase::Failed,
            address: Some("http://127.0.0.1:47841/mcp".into()),
            error: Some("无法监听 127.0.0.1:47841：Address already in use".into()),
            clients: Vec::new(),
            activity: Vec::new(),
        }),
        UiEvent::Mcp(mcp_status()),
        UiEvent::Mcp(McpStatus { available: true, ..McpStatus::default() }),
        UiEvent::Mcp(McpStatus::default()),
        // The model library: every `ModelInstallState` variant across these three lists.
        models_event(models_installed_and_downloading()),
        models_event(models_other_states()),
        models_event(models_package_failed()),
        models_event(models_not_installed()),
        models_event(Vec::new()),
        // Every updater state the settings page discriminates on, in the order the shell publishes
        // them (check → download → ready → install), plus the two terminal ones.
        UiEvent::Update(UpdateStatus::Idle),
        UiEvent::Update(UpdateStatus::Checking),
        UiEvent::Update(UpdateStatus::UpToDate { version: "0.0.1".into(), checked_at: TRUSTED_AT }),
        UiEvent::Update(UpdateStatus::Available {
            version: "2.1.0".into(),
            current: "0.0.1".into(),
            notes: Some("修复听写热键冲突".into()),
            date: Some("2026-09-25T08:00:00Z".into()),
        }),
        UiEvent::Update(UpdateStatus::Available { version: "2.1.0".into(), current: "0.0.1".into(), notes: None, date: None }),
        UiEvent::Update(UpdateStatus::Downloading { version: "2.1.0".into(), received: 4_194_304, total: Some(15_728_640) }),
        UiEvent::Update(UpdateStatus::Downloading { version: "2.1.0".into(), received: 4_194_304, total: None }),
        UiEvent::Update(UpdateStatus::Ready { version: "2.1.0".into() }),
        UiEvent::Update(UpdateStatus::Installing { version: "2.1.0".into() }),
        UiEvent::Update(UpdateStatus::Failed { message: "updater: 无法连接更新源".into() }),
        UiEvent::Update(UpdateStatus::Store { version: "0.0.1".into() }),
        UiEvent::Update(UpdateStatus::Disabled),
        // The vocabulary lists (docs/dictation.md §16.4), full and empty.
        dictionary_event(dictionary()),
        dictionary_event(Vec::new()),
        rules_event(rules()),
        rules_event(Vec::new()),
        // The pairs the learning suggestions leave out (docs/dictation.md §16.10), and none.
        UiEvent::VocabularyIgnored { pairs: ignored_pairs() },
        UiEvent::VocabularyIgnored { pairs: Vec::new() },
        // The learn notice (docs/dictation.md §35): learned and waiting behind a take's result,
        // shown after 加入词典 and its 撤销, each reason there was nothing to learn, and gone.
        UiEvent::LearnNotice {
            notice: Some(LearnNotice {
                id: 4,
                outcome: LearnOutcome::Learned {
                    pairs: vec![SuggestionPick { heard: "Quinn for".into(), polished: "Qwen 4".into(), history_id: uuid(HISTORY_ID) }],
                    safe: true,
                },
                shown: false,
                accepted: None,
                undone: None,
            }),
        },
        UiEvent::LearnNotice {
            notice: Some(LearnNotice {
                id: 4,
                outcome: LearnOutcome::Learned {
                    pairs: vec![SuggestionPick { heard: "非书".into(), polished: "飞书".into(), history_id: uuid(HISTORY_ID) }],
                    safe: true,
                },
                shown: true,
                accepted: Some(NoticeAccepted { added: 1, refused: 0, undo: Some(uuid(HISTORY_ID)) }),
                undone: Some(BatchUndoOutcome::Undone),
            }),
        },
        learn_notice(LearnOutcome::Learned {
            pairs: vec![SuggestionPick { heard: "非".into(), polished: "飞".into(), history_id: uuid(HISTORY_ID) }],
            safe: false,
        }),
        learn_notice(LearnOutcome::NoPairs),
        learn_notice(LearnOutcome::Unchanged),
        // §35: the paragraph around the selection was read, or only the selection was compared.
        learn_notice(LearnOutcome::NoMatch { context: true }),
        learn_notice(LearnOutcome::NoMatch { context: false }),
        learn_notice(LearnOutcome::NoSelection),
        learn_notice(LearnOutcome::TooLong { max: 8000 }),
        learn_notice(LearnOutcome::Terminal),
        learn_notice(LearnOutcome::HistoryOff),
        learn_notice(LearnOutcome::Failed { message: "clipboard: 无法读取剪贴板".into() }),
        UiEvent::LearnNotice { notice: None },
        // Voice edit (docs/dictation.md §19): the edit hotkey switched off, and an edit take in every
        // phase the pill discriminates on, with the four refusals.
        // The notice of the built-in clean-up closed (docs/dictation.md §3.19), left out while false,
        // and so is a reminder the user has not seen; the setup guide still to open by itself (§15.1),
        // left out for everyone but a new install; that the translation and the assistant were given
        // keys (§39.5), left out until they were, and the notice of the keys an update gave.
        UiEvent::Settings(Box::new(Settings {
            edit_hotkey: None,
            refine_retired_seen: true,
            refine_reminder: voltip_core::RefineReminder::Reminded,
            setup_guide_pending: true,
            mode_keys_given: true,
            keys_notice: true,
            ..settings()
        })),
        UiEvent::Dictation(DictationStatus {
            phase: DictationPhase::Listening {
                started_at: AT_MS + 180,
                ready: true,
                // A voice edit is always a whole take: its live text is a preview.
                live: Some(LiveText { committed: Vec::new(), current: EDIT_INSTRUCTION.into(), streaming: false, ..live_text() }),
                locked: false,
            },
            session: 20,
            context: None,
            kind: TakeKind::Edit,
            remote: None,
            preset: None,
            source: None,
            segments: None,
            recording: None,
            retake: false,
            has_selection: false,
            undecided: false,
        }),
        UiEvent::Dictation(DictationStatus {
            phase: DictationPhase::Processing {
                stage: ProcessingStage::Refining,
                started_at: AT_MS + 1400,
                stage_started_at: AT_MS + 1400,
                preview: Some(EDIT_INSTRUCTION.into()),
            },
            session: 20,
            context: None,
            kind: TakeKind::Edit,
            remote: None,
            preset: None,
            source: None,
            segments: None,
            recording: None,
            retake: false,
            has_selection: false,
            undecided: false,
        }),
        UiEvent::Dictation(DictationStatus {
            phase: DictationPhase::Done {
                text: EDIT_REWRITE.into(),
                raw_text: EDIT_INSTRUCTION.into(),
                chars: EDIT_REWRITE.chars().count(),
                via: Via::Paste,
                refined: true,
                duration_ms: 1400,
                asr_ms: 380,
                refine_ms: Some(900),
                refine_failure: None,
                refine_error: None,
                mode: OutputMode::WholeTake,
                segments: None,
                live_error: None,
                clipboard_code: None,
                check: None,
                timing: None,
                rest: None,
            },
            session: 20,
            context: Some(TakeContext { app: AppRef { id: "slack".into(), name: "Slack".into() }, scene: None }),
            kind: TakeKind::Edit,
            remote: None,
            preset: None,
            source: None,
            segments: None,
            recording: None,
            retake: false,
            has_selection: false,
            undecided: false,
        }),
        UiEvent::Dictation(DictationStatus {
            phase: DictationPhase::Failed { code: FailureCode::NoSelection, message: "没有选中文本".into(), text: None },
            session: 21,
            context: None,
            kind: TakeKind::Edit,
            remote: None,
            preset: None,
            source: None,
            segments: None,
            recording: None,
            retake: false,
            has_selection: false,
            undecided: false,
        }),
        UiEvent::Dictation(DictationStatus {
            phase: DictationPhase::Failed {
                code: FailureCode::SelectionTooLong, message: "选中文本过长：2400 字（上限 2000 字）".into(), text: None
            },
            session: 22,
            context: None,
            kind: TakeKind::Edit,
            remote: None,
            preset: None,
            source: None,
            segments: None,
            recording: None,
            retake: false,
            has_selection: false,
            undecided: false,
        }),
        UiEvent::Dictation(DictationStatus {
            phase: DictationPhase::Failed {
                code: FailureCode::Selection, message: "selection: keystroke: no copy tool on Wayland · GNOME".into(), text: None
            },
            session: 23,
            context: None,
            kind: TakeKind::Edit,
            remote: None,
            preset: None,
            source: None,
            segments: None,
            recording: None,
            retake: false,
            has_selection: false,
            undecided: false,
        }),
        UiEvent::Dictation(DictationStatus {
            phase: DictationPhase::Failed {
                code: FailureCode::EditUnavailable,
                message: "edit: 语音编辑需要 AI 服务，目前尚未配置。请在「AI 与模型」的「润色与问答模型」页添加并设为当前".into(),
                text: None,
            },
            session: 24,
            context: None,
            kind: TakeKind::Edit,
            remote: None,
            preset: None,
            source: None,
            segments: None,
            recording: None,
            retake: false,
            has_selection: false,
            undecided: false,
        }),
        // §19.2: a terminal in front — refused before the copy chord and the microphone.
        UiEvent::Dictation(DictationStatus {
            phase: DictationPhase::Failed {
                code: FailureCode::EditInTerminal, message: "终端里不支持语音编辑：终端里的选区不能被替换".into(), text: None
            },
            session: 25,
            context: None,
            kind: TakeKind::Edit,
            remote: None,
            preset: None,
            source: None,
            segments: None,
            recording: None,
            retake: false,
            has_selection: false,
            undecided: false,
        }),
        // docs/dictation.md §14.9: GNOME's remote-desktop portal could not be used for the paste,
        // so the text was copied — the 远程交互不可用 card.
        UiEvent::Dictation(DictationStatus {
            phase: DictationPhase::Done {
                text: RAW_TEXT.into(),
                raw_text: RAW_TEXT.into(),
                chars: RAW_TEXT.chars().count(),
                via: Via::Clipboard,
                refined: false,
                duration_ms: 3200,
                asr_ms: 640,
                refine_ms: None,
                refine_failure: None,
                refine_error: None,
                mode: OutputMode::WholeTake,
                segments: None,
                live_error: None,
                clipboard_code: Some(ClipboardCode::RemoteUnavailable),
                check: None,
                timing: None,
                rest: None,
            },
            session: 26,
            context: None,
            kind: TakeKind::Dictation,
            remote: None,
            preset: None,
            source: None,
            segments: None,
            recording: None,
            retake: false,
            has_selection: false,
            undecided: false,
        }),
        // docs/dictation.md §12, §14.3: 边说边输入 typed the first sentence, then another window came
        // to the front; the rest was copied, and the card offers only that (`rest`).
        UiEvent::Dictation(DictationStatus {
            phase: DictationPhase::Done {
                text: "你好，世界。今天天气很好。".into(),
                raw_text: "你好，世界。今天天气很好。".into(),
                chars: "你好，世界。今天天气很好。".chars().count(),
                via: Via::Clipboard,
                refined: false,
                duration_ms: 3200,
                asr_ms: 120,
                refine_ms: None,
                refine_failure: None,
                refine_error: None,
                mode: OutputMode::LiveInject,
                segments: None,
                live_error: None,
                clipboard_code: Some(ClipboardCode::TargetChanged),
                check: None,
                timing: None,
                rest: Some("今天天气很好。".into()),
            },
            session: 8,
            context: None,
            kind: TakeKind::Dictation,
            remote: None,
            preset: None,
            source: None,
            segments: None,
            recording: None,
            retake: false,
            has_selection: false,
            undecided: false,
        }),
        // The scenes (docs/dictation.md §18.6), full and empty.
        scenes_event(scenes()),
        scenes_event(Vec::new()),
        presets_event(custom_presets()),
        presets_event(Vec::new()),
        // 试运行 (docs/dictation.md §21): a text, and a refusal without an AI service.
        UiEvent::PresetTry {
            id: 3,
            outcome: PresetTryOutcome::Ok { text: "Meeting at 10 a.m. tomorrow.".into(), latency_ms: 820, model: REFINE_MODEL.into() },
        },
        UiEvent::PresetTry { id: 4, outcome: PresetTryOutcome::Failed { reason: voltip_core::PRESET_TRY_UNCONFIGURED.into() } },
        // 用 AI 预设处理 (docs/dictation.md §22): progress, the stored result, a failure, a cancel.
        UiEvent::HistoryProcess { request_id: 5, id: uuid(HISTORY_ID), state: ProcessState::Running { done: 2, total: 5 } },
        UiEvent::HistoryProcess { request_id: 5, id: uuid(HISTORY_ID), state: ProcessState::Done { processed: processed_text() } },
        UiEvent::HistoryProcess {
            request_id: 6,
            id: uuid(HISTORY_ID),
            state: ProcessState::Failed { reason: voltip_core::history::process::PROCESS_UNCONFIGURED.into() },
        },
        UiEvent::HistoryProcess { request_id: 7, id: uuid(HISTORY_ID), state: ProcessState::Cancelled },
        // docs/dictation.md §26: the kept recordings, and the phone's (none kept there).
        UiEvent::AudioCache(audio_cache()),
        UiEvent::AudioCache(AudioCacheView::default()),
        // docs/dictation.md §31: the import queue, a file that nothing was said in, the phone (no
        // imports), and an imported file's entry.
        UiEvent::Imports(imports_view()),
        UiEvent::Imports(ImportsView {
            available: true,
            extensions: vec!["wav".into()],
            jobs: vec![ImportJob {
                id: uuid(IMPORT_IDS[0]),
                name: "静音.wav".into(),
                size: 1_024,
                duration_ms: Some(2_000),
                paused: false,
                state: ImportState::Failed { failure: ImportFailure::NoSpeech, resumable: false },
            }],
        }),
        UiEvent::Imports(ImportsView::default()),
        history_event(vec![imported_history_entry()]),
        // docs/dictation.md §4.6.1: the automatic backups in a folder of the user's, the default
        // folder before it was looked at, and the phone (none made there).
        UiEvent::AutoBackup(auto_backup()),
        UiEvent::AutoBackup(AutoBackupView { folder: auto_backup().default_folder, custom: false, last: None, failure: None, notice: None, ..auto_backup() }),
        UiEvent::AutoBackup(AutoBackupView::default()),
        // docs/dictation.md §30.5: a 试识别 running, its result, one in 边说边输入, a failed one, and none
        // to try.
        UiEvent::RecognitionTrial { trial: TrialView::Running { recording: uuid(RECORDING_ID), started_at: AT_MS } },
        UiEvent::RecognitionTrial { trial: TrialView::Done(Box::new(trial_result())) },
        UiEvent::RecognitionTrial {
            trial: TrialView::Done(Box::new(TrialResult {
                asr_provider: ProviderId::Builtin,
                asr_model: "Qwen/Qwen3-ASR-1.7B".into(),
                asr_fallback: Some(voltip_core::dictation::SwitchReason::Quota),
                glossary_sent: false,
                refined: false,
                refine_provider: None,
                refine_model: None,
                refine_ms: Some(1_200),
                refine_failure: Some(RefineFailure::Truncated),
                ..trial_result()
            })),
        },
        // docs/dictation.md §3.19: the one that finds the built-in clean-up closed.
        UiEvent::RecognitionTrial {
            trial: TrialView::Done(Box::new(TrialResult {
                refined: false,
                refine_provider: None,
                refine_model: None,
                refine_ms: None,
                refine_failure: Some(RefineFailure::Closed),
                ..trial_result()
            })),
        },
        // In 边说边输入 a take is never cleaned up (docs/dictation.md §12), and neither is its trial.
        UiEvent::RecognitionTrial {
            trial: TrialView::Done(Box::new(TrialResult {
                refined: false,
                refine_provider: None,
                refine_model: None,
                refine_ms: None,
                live_inject: true,
                ..trial_result()
            })),
        },
        UiEvent::RecognitionTrial {
            trial: TrialView::Failed {
                recording: Some(uuid(RECORDING_ID)),
                failure: TrialFailure::Failed { code: FailureCode::Asr, message: "asr: 503 service unavailable".into() },
            },
        },
        UiEvent::RecognitionTrial { trial: TrialView::Failed { recording: None, failure: TrialFailure::NoRecording } },
        // docs/dictation.md §10.9: a move halfway, every way one ends, and the phone (no library).
        UiEvent::ModelsLocation(models_location()),
        UiEvent::ModelsLocation(ModelsLocationView { moving: None, last: Some(ModelsMoveOutcome::Cancelled), ..models_location() }),
        UiEvent::ModelsLocation(ModelsLocationView {
            moving: None,
            last: Some(ModelsMoveOutcome::Failed {
                message: "所选位置空间不足：移动模型需要 1031 MB 空闲空间，当前可用 512 MB".into()
            }),
            ..models_location()
        }),
        UiEvent::ModelsLocation(ModelsLocationView::default()),
    ]);
    events.extend(home_events());
    events.extend(mode_events());
    events.extend(paste_results());
    events
}

/// The history's paste button (`voltip_core::paste`): every outcome with every reason, so the
/// TypeScript enums are checked against all the Rust names.
fn paste_results() -> Vec<UiEvent> {
    let copied = [CopyReason::NoProbe, CopyReason::Timeout, CopyReason::TargetChanged, CopyReason::ClipboardOnly, CopyReason::PasteFailed]
        .map(|reason| PasteOutcome::Copied { reason });
    let failed = [PasteFailure::Busy, PasteFailure::Invalid, PasteFailure::Timeout, PasteFailure::Inject, PasteFailure::Unsupported]
        .map(|reason| PasteOutcome::Failed { reason });
    std::iter::once(PasteOutcome::Pasted)
        .chain(copied)
        .chain(failed)
        .zip(1..)
        .map(|(outcome, request_id)| UiEvent::PasteResult { request_id, outcome })
        .collect()
}

/// Variant name for a parsed command; exhaustive so a new variant must be added to the fixture.
fn command_variant(cmd: &UiCommand) -> &'static str {
    match cmd {
        UiCommand::PairingStart => "PairingStart",
        UiCommand::PairingJoinCode { .. } => "PairingJoinCode",
        UiCommand::PairingJoinTicket { .. } => "PairingJoinTicket",
        UiCommand::PairingConfirm => "PairingConfirm",
        UiCommand::PairingReject => "PairingReject",
        UiCommand::PairingCancel => "PairingCancel",
        UiCommand::PairingReset => "PairingReset",
        UiCommand::DeviceForget { .. } => "DeviceForget",
        UiCommand::DeviceSyncSet { .. } => "DeviceSyncSet",
        UiCommand::DeviceRename { .. } => "DeviceRename",
        UiCommand::SendText { .. } => "SendText",
        UiCommand::SettingsSetRelay { .. } => "SettingsSetRelay",
        UiCommand::SettingsSetTheme { .. } => "SettingsSetTheme",
        UiCommand::SettingsSetSystemThemePair { .. } => "SettingsSetSystemThemePair",
        UiCommand::SettingsSetHotkey { .. } => "SettingsSetHotkey",
        UiCommand::SettingsSetEditHotkey { .. } => "SettingsSetEditHotkey",
        UiCommand::SettingsSetCopyLastHotkey { .. } => "SettingsSetCopyLastHotkey",
        UiCommand::SettingsSetLearnHotkey { .. } => "SettingsSetLearnHotkey",
        UiCommand::SettingsSetHomeHotkey { .. } => "SettingsSetHomeHotkey",
        UiCommand::SettingsSetSoloKey { .. } => "SettingsSetSoloKey",
        UiCommand::SettingsSetModeKeys { .. } => "SettingsSetModeKeys",
        UiCommand::SettingsApplyRecommendedKeys => "SettingsApplyRecommendedKeys",
        UiCommand::SettingsSetTranslateTargets { .. } => "SettingsSetTranslateTargets",
        UiCommand::TranslateTargetSet { .. } => "TranslateTargetSet",
        UiCommand::TakeSwitchKind { .. } => "TakeSwitchKind",
        UiCommand::SettingsSetOverlayStyle { .. } => "SettingsSetOverlayStyle",
        UiCommand::SettingsSetMicrophone { .. } => "SettingsSetMicrophone",
        UiCommand::SettingsSetRecording { .. } => "SettingsSetRecording",
        UiCommand::SettingsSetLocale { .. } => "SettingsSetLocale",
        UiCommand::SettingsSetAutoUpdate { .. } => "SettingsSetAutoUpdate",
        UiCommand::SettingsSetHistory { .. } => "SettingsSetHistory",
        UiCommand::SettingsSetAudioCache { .. } => "SettingsSetAudioCache",
        UiCommand::SettingsSetBackup { .. } => "SettingsSetBackup",
        UiCommand::BackupFolderReset => "BackupFolderReset",
        UiCommand::BackupNoticeDismiss => "BackupNoticeDismiss",
        UiCommand::AudioCacheClear => "AudioCacheClear",
        UiCommand::AudioCacheDelete { .. } => "AudioCacheDelete",
        UiCommand::AudioRetake { .. } => "AudioRetake",
        UiCommand::RecognitionTrial => "RecognitionTrial",
        UiCommand::SettingsSetOverlay { .. } => "SettingsSetOverlay",
        UiCommand::PhoneTakeStart { .. } => "PhoneTakeStart",
        UiCommand::PhoneTakeStop => "PhoneTakeStop",
        UiCommand::PhoneTakeCancel => "PhoneTakeCancel",
        UiCommand::PhoneTextSend { .. } => "PhoneTextSend",
        UiCommand::SentTextsClear => "SentTextsClear",
        UiCommand::SettingsSetPairingAlwaysOn { .. } => "SettingsSetPairingAlwaysOn",
        UiCommand::RelayReconnect => "RelayReconnect",
        UiCommand::DevicesRefresh => "DevicesRefresh",
        UiCommand::ConnectivityCheck => "ConnectivityCheck",
        UiCommand::DictationStart => "DictationStart",
        UiCommand::DictationStop => "DictationStop",
        UiCommand::DictationCancel => "DictationCancel",
        UiCommand::DictationDismiss { .. } => "DictationDismiss",
        UiCommand::LearnNoticeAccept { .. } => "LearnNoticeAccept",
        UiCommand::LearnNoticeUndo { .. } => "LearnNoticeUndo",
        UiCommand::LearnNoticeDismiss { .. } => "LearnNoticeDismiss",
        UiCommand::LearnNoticeKeep { .. } => "LearnNoticeKeep",
        UiCommand::HotkeyEdge { .. } => "HotkeyEdge",
        UiCommand::SettingsSetActivation { .. } => "SettingsSetActivation",
        UiCommand::SettingsSetEngines { .. } => "SettingsSetEngines",
        UiCommand::SettingsPatchEngines { .. } => "SettingsPatchEngines",
        UiCommand::ProviderKeySet { .. } => "ProviderKeySet",
        UiCommand::EnginesQuotaReset { .. } => "EnginesQuotaReset",
        UiCommand::ProviderProbe { .. } => "ProviderProbe",
        UiCommand::ProviderModelsRefresh { .. } => "ProviderModelsRefresh",
        UiCommand::HistoryDelete { .. } => "HistoryDelete",
        UiCommand::HistoryClear => "HistoryClear",
        UiCommand::HistoryStar { .. } => "HistoryStar",
        UiCommand::HistoryClearCorrected { .. } => "HistoryClearCorrected",
        UiCommand::HistoryProcess { .. } => "HistoryProcess",
        UiCommand::HistoryProcessCancel { .. } => "HistoryProcessCancel",
        UiCommand::ModelDownload { .. } => "ModelDownload",
        UiCommand::ModelCancel { .. } => "ModelCancel",
        UiCommand::ModelRemove { .. } => "ModelRemove",
        UiCommand::ModelImport { .. } => "ModelImport",
        UiCommand::ModelTermsAccept { .. } => "ModelTermsAccept",
        UiCommand::ModelsLocationReset => "ModelsLocationReset",
        UiCommand::ModelsLocationCancel => "ModelsLocationCancel",
        UiCommand::DictionaryAdd { .. } => "DictionaryAdd",
        UiCommand::DictionaryUpdate { .. } => "DictionaryUpdate",
        UiCommand::DictionaryRemove { .. } => "DictionaryRemove",
        UiCommand::DictionaryReorder { .. } => "DictionaryReorder",
        UiCommand::VocabularySuggestionIgnore { .. } => "VocabularySuggestionIgnore",
        UiCommand::VocabularySuggestionUnignore { .. } => "VocabularySuggestionUnignore",
        UiCommand::RulesAdd { .. } => "RulesAdd",
        UiCommand::RulesUpdate { .. } => "RulesUpdate",
        UiCommand::RulesRemove { .. } => "RulesRemove",
        UiCommand::RulesReorder { .. } => "RulesReorder",
        UiCommand::RulesImport { .. } => "RulesImport",
        UiCommand::ScenesAdd { .. } => "ScenesAdd",
        UiCommand::ScenesUpdate { .. } => "ScenesUpdate",
        UiCommand::ScenesRemove { .. } => "ScenesRemove",
        UiCommand::ScenesReorder { .. } => "ScenesReorder",
        UiCommand::ScenesRestore { .. } => "ScenesRestore",
        UiCommand::PresetsAdd { .. } => "PresetsAdd",
        UiCommand::PresetsUpdate { .. } => "PresetsUpdate",
        UiCommand::PresetsRemove { .. } => "PresetsRemove",
        UiCommand::PresetsTry { .. } => "PresetsTry",
        UiCommand::SettingsSetContextSharing { .. } => "SettingsSetContextSharing",
        UiCommand::SettingsSetPinnedScene { .. } => "SettingsSetPinnedScene",
        UiCommand::SettingsSetPhoneTalk { .. } => "SettingsSetPhoneTalk",
        UiCommand::SettingsSetServe { .. } => "SettingsSetServe",
        UiCommand::ServeCopyToken => "ServeCopyToken",
        UiCommand::ServeRotateToken => "ServeRotateToken",
        UiCommand::SettingsSetMcp { .. } => "SettingsSetMcp",
        UiCommand::McpCopyToken => "McpCopyToken",
        UiCommand::McpRotateToken => "McpRotateToken",
        UiCommand::McpCopySetup { .. } => "McpCopySetup",
        UiCommand::McpUndo { .. } => "McpUndo",
        UiCommand::SettingsSetProxy { .. } => "SettingsSetProxy",
        UiCommand::NetworkRefresh => "NetworkRefresh",
        UiCommand::SettingsSetHome { .. } => "SettingsSetHome",
        UiCommand::HomeProbe { .. } => "HomeProbe",
        UiCommand::HomeSyncNames => "HomeSyncNames",
        UiCommand::RefineNoticeClose => "RefineNoticeClose",
        UiCommand::RefineRetiredClose => "RefineRetiredClose",
        UiCommand::RefineReminder { .. } => "RefineReminder",
        UiCommand::SetupGuideClose => "SetupGuideClose",
        UiCommand::PromptShown { .. } => "PromptShown",
        UiCommand::StarOpened => "StarOpened",
        UiCommand::WechatFollowed => "WechatFollowed",
        UiCommand::KeysNoticeDismiss => "KeysNoticeDismiss",
        UiCommand::UsageRefresh => "UsageRefresh",
        UiCommand::UsageNoticeDismiss { .. } => "UsageNoticeDismiss",
        UiCommand::ImportAdd { .. } => "ImportAdd",
        UiCommand::ImportCancel { .. } => "ImportCancel",
        UiCommand::ImportRetry { .. } => "ImportRetry",
        UiCommand::ImportRemove { .. } => "ImportRemove",
    }
}

/// `(tauri command name, args object exactly as `TauriBackend.invoke` sends it, expected variant)`.
fn all_commands() -> Vec<(&'static str, Value, &'static str)> {
    vec![
        ("pairing_start", Value::Null, "PairingStart"),
        ("pairing_join_code", json!({ "code": "483 921" }), "PairingJoinCode"),
        ("pairing_join_ticket", json!({ "uri": "voltip://pair?v=1&t=QUJDREVGR0g" }), "PairingJoinTicket"),
        ("pairing_confirm", Value::Null, "PairingConfirm"),
        ("pairing_reject", Value::Null, "PairingReject"),
        ("pairing_cancel", Value::Null, "PairingCancel"),
        ("pairing_reset", Value::Null, "PairingReset"),
        ("device_forget", json!({ "publicKey": PHONE_KEY.to_hex() }), "DeviceForget"),
        // docs/dictation.md §20.8: the computer's switch per phone.
        ("device_sync_set", json!({ "publicKey": PHONE_KEY.to_hex(), "on": false }), "DeviceSyncSet"),
        ("device_rename", json!({ "name": "Studio" }), "DeviceRename"),
        ("send_text", json!({ "publicKey": PHONE_KEY.to_hex(), "body": "把 fetchUser 改成 async" }), "SendText"),
        ("settings_set_relay", json!({ "url": RELAY_URL, "enabled": true }), "SettingsSetRelay"),
        ("settings_set_theme", json!({ "theme": "deepsea", "followSystem": true }), "SettingsSetTheme"),
        ("settings_set_system_theme_pair", json!({ "pair": "mint" }), "SettingsSetSystemThemePair"),
        ("settings_set_hotkey", json!({ "hotkey": "Ctrl+Alt+Space" }), "SettingsSetHotkey"),
        // docs/dictation.md §19: the voice-edit hotkey (`null` switches it off).
        ("settings_set_edit_hotkey", json!({ "hotkey": "Ctrl+Alt+Shift+E" }), "SettingsSetEditHotkey"),
        // docs/dictation.md §28: the 复制上一条结果 hotkey (`null` assigns none).
        ("settings_set_copy_last_hotkey", json!({ "hotkey": "Ctrl+Shift+V" }), "SettingsSetCopyLastHotkey"),
        // docs/dictation.md §35: the 从选中文字学习 hotkey (`null` assigns none).
        ("settings_set_learn_hotkey", json!({ "hotkey": "Ctrl+Alt+L" }), "SettingsSetLearnHotkey"),
        // docs/dictation.md §36: the home hotkey (`null` assigns none).
        ("settings_set_home_hotkey", json!({ "hotkey": "Ctrl+Alt+H" }), "SettingsSetHomeHotkey"),
        // docs/dictation.md §13.1: the lone-key trigger (`null` switches it off).
        ("settings_set_solo_key", json!({ "key": "mouse_back" }), "SettingsSetSoloKey"),
        // docs/dictation.md §39.4: the second keys and the chords of the translation and the
        // question, set together (`null` assigns none); then the keys recommended for this computer.
        (
            "settings_set_mode_keys",
            json!({
                "translateCombo": "right_shift",
                "askCombo": "space",
                "translateSelectionCombo": "period",
                "translateHotkey": null,
                "askHotkey": "Ctrl+Alt+Q",
                "translateSelectionHotkey": "Ctrl+Alt+U",
            }),
            "SettingsSetModeKeys",
        ),
        ("settings_apply_recommended_keys", Value::Null, "SettingsApplyRecommendedKeys"),
        // docs/dictation.md §39.2: the languages a translation is written in, and the one in use.
        ("settings_set_translate_targets", json!({ "targets": ["en", "zh", "ja"], "current": "ja" }), "SettingsSetTranslateTargets"),
        ("translate_target_set", json!({ "target": "zh" }), "TranslateTargetSet"),
        // docs/dictation.md §39.4: the recording take becomes a question.
        ("take_switch_kind", json!({ "kind": "ask" }), "TakeSwitchKind"),
        // docs/dictation.md §39.6: what the pill looks like, sent whole.
        (
            "settings_set_overlay_style",
            json!({ "style": { "layout": "minimal", "wave": "aurora", "color": "#0a84ff", "surface": "dark", "size": "small", "text": "line" } }),
            "SettingsSetOverlayStyle",
        ),
        ("settings_set_microphone", json!({ "device": "wasapi:{0.0.1.00000000}.{c2}" }), "SettingsSetMicrophone"),
        // docs/dictation.md §22: the source, the output device, the longest length of a take, the
        // echo cancellation of a mixed one (§22.6) and the ready sound (§30.3).
        (
            "settings_set_recording",
            json!({
                "recording": { "source": "mixed", "output_device": "wasapi:{0.0.0.00000000}.{a1}", "max_minutes": 60, "echo_cancel": false, "ready_sound": "silent" }
            }),
            "SettingsSetRecording",
        ),
        ("settings_set_locale", json!({ "locale": "zh-tw" }), "SettingsSetLocale"),
        ("settings_set_auto_update", json!({ "enabled": true }), "SettingsSetAutoUpdate"),
        ("settings_set_history", json!({ "enabled": false, "keep": 100 }), "SettingsSetHistory"),
        // docs/dictation.md §26: the audio cache.
        ("settings_set_audio_cache", json!({ "enabled": true, "keep": 50, "maxMb": 500 }), "SettingsSetAudioCache"),
        ("audio_cache_clear", Value::Null, "AudioCacheClear"),
        ("audio_cache_delete", json!({ "id": RECORDING_ID_2 }), "AudioCacheDelete"),
        // docs/dictation.md §30.5: 用最近一条录音试一下.
        ("recognition_trial", Value::Null, "RecognitionTrial"),
        // docs/dictation.md §4.6.1: the weekly backup, the default folder again, home's notice closed.
        ("settings_set_backup", json!({ "weekly": false }), "SettingsSetBackup"),
        ("backup_folder_reset", Value::Null, "BackupFolderReset"),
        ("backup_notice_dismiss", Value::Null, "BackupNoticeDismiss"),
        // §26.4: on other models than the settings', for that take only.
        (
            "audio_retake",
            // docs/dictation.md §30.4: 不裁剪静音重新识别 keeps the silence for that take.
            json!({ "id": RECORDING_ID_2, "asr": { "kind": "remote", "provider": "custom", "model": "whisper-2" }, "refine": { "kind": "off" }, "vadTrim": false }),
            "AudioRetake",
        ),
        ("settings_set_overlay", json!({ "placement": "top", "position": { "monitor": "DP-1", "x": 2500, "y": 9000 } }), "SettingsSetOverlay"),
        ("phone_take_start", json!({ "publicKey": DESKTOP_KEY.to_hex() }), "PhoneTakeStart"),
        ("phone_take_stop", Value::Null, "PhoneTakeStop"),
        ("phone_take_cancel", Value::Null, "PhoneTakeCancel"),
        // docs/dictation.md §20.6: text from the phone, and forgetting the list.
        ("phone_text_send", json!({ "publicKey": DESKTOP_KEY.to_hex(), "body": "会议改到三点", "source": "typed" }), "PhoneTextSend"),
        ("sent_texts_clear", Value::Null, "SentTextsClear"),
        // The network changed: check the relay socket now (docs/pairing.md 「重连」).
        ("relay_reconnect", Value::Null, "RelayReconnect"),
        // Always-on pairing (docs/pairing.md 「常开配对」).
        ("settings_set_pairing_always_on", json!({ "enabled": true }), "SettingsSetPairingAlwaysOn"),
        ("devices_refresh", Value::Null, "DevicesRefresh"),
        ("connectivity_check", Value::Null, "ConnectivityCheck"),
        ("dictation_start", Value::Null, "DictationStart"),
        ("dictation_stop", Value::Null, "DictationStop"),
        ("dictation_cancel", Value::Null, "DictationCancel"),
        // docs/dictation.md §28: the result card's 关闭, for the take whose card it is.
        ("dictation_dismiss", json!({ "session": 3 }), "DictationDismiss"),
        // docs/dictation.md §35: the learn notice's buttons.
        ("learn_notice_accept", json!({ "id": 4 }), "LearnNoticeAccept"),
        ("learn_notice_undo", json!({ "id": 4 }), "LearnNoticeUndo"),
        ("learn_notice_dismiss", json!({ "id": 4 }), "LearnNoticeDismiss"),
        ("learn_notice_keep", json!({ "id": 4 }), "LearnNoticeKeep"),
        // The activation machine's inputs (docs/dictation.md §13): one CLI press — of the voice-edit
        // key (`voltip --edit-toggle`, §19) — and one mode change.
        ("hotkey_edge", json!({ "pressed": true, "atMs": AT_MS, "source": "cli", "purpose": "edit" }), "HotkeyEdge"),
        ("settings_set_activation", json!({ "activation": "hold_or_toggle", "holdThresholdMs": 300, "extraRecordingMs": 150 }), "SettingsSetActivation"),
        // One sample per command (the TS contract test replays each once). The on-device shape
        // carries the local fields (`local_model`, `local_device`, `local_gpu`, `local_threads`);
        // the provider shape is the `settings` event.
        ("settings_set_engines", json!({ "engines": local_engine_settings() }), "SettingsSetEngines"),
        // One change (docs/frontend.md §3): a switch, an optional choice taken back, one provider's
        // settings and another's removed.
        (
            "settings_patch_engines",
            json!({ "patch": { "refine_enabled": false, "language": null, "providers": { "groq": { "asr_model": "whisper-large-v3-turbo" }, "custom": null } } }),
            "SettingsPatchEngines",
        ),
        ("provider_key_set", json!({ "provider": "groq", "kind": "llm", "value": "gsk_example_not_a_real_key" }), "ProviderKeySet"),
        ("provider_probe", json!({ "provider": "custom", "kind": "asr", "baseUrl": "http://192.168.1.20:8000/v1", "key": null }), "ProviderProbe"),
        // A model list opens (docs/dictation.md §3.3).
        ("provider_models_refresh", json!({ "provider": "aliyun", "kind": "asr" }), "ProviderModelsRefresh"),
        // 重新检查 on the fallback models (docs/dictation.md §3.5).
        ("engines_quota_reset", json!({ "kind": "asr" }), "EnginesQuotaReset"),
        ("history_delete", json!({ "id": HISTORY_ID }), "HistoryDelete"),
        ("history_clear", Value::Null, "HistoryClear"),
        ("history_star", json!({ "id": HISTORY_ID, "starred": true }), "HistoryStar"),
        ("history_clear_corrected", json!({ "id": HISTORY_ID }), "HistoryClearCorrected"),
        // 用 AI 预设处理 (docs/dictation.md §22).
        ("history_process", json!({ "requestId": 5, "id": HISTORY_ID, "preset": "notes" }), "HistoryProcess"),
        ("history_process_cancel", json!({ "requestId": 5 }), "HistoryProcessCancel"),
        ("model_download", json!({ "id": SENSE_VOICE_ID }), "ModelDownload"),
        ("model_cancel", json!({ "id": SENSE_VOICE_ID }), "ModelCancel"),
        ("model_remove", json!({ "id": PARAFORMER_ID }), "ModelRemove"),
        ("model_import", json!({ "id": SENSE_VOICE_ID }), "ModelImport"),
        // docs/dictation.md §10.10: agreeing to MedASR's terms on this computer.
        ("model_terms_accept", json!({ "id": "medasr" }), "ModelTermsAccept"),
        // docs/dictation.md §10.9: back to the default folder, and stopping a move.
        ("models_location_reset", Value::Null, "ModelsLocationReset"),
        ("models_location_cancel", Value::Null, "ModelsLocationCancel"),
        // The vocabulary (docs/dictation.md §16.4): the add from a history entry carries every key.
        (
            "dictionary_add",
            json!({ "entry": DictionaryDraft { term: "good idea".into(), heard_as: vec!["谷歌IDR".into()], enabled: true }, "historyId": HISTORY_ID }),
            "DictionaryAdd",
        ),
        (
            "dictionary_update",
            json!({ "id": DICT_ID, "entry": DictionaryDraft { term: "fetchUser".into(), heard_as: vec!["fetch user".into()], enabled: false } }),
            "DictionaryUpdate",
        ),
        ("dictionary_remove", json!({ "id": DICT_ID_2 }), "DictionaryRemove"),
        ("dictionary_reorder", json!({ "ids": [DICT_ID_2, DICT_ID] }), "DictionaryReorder"),
        ("vocabulary_suggestion_ignore", json!({ "heard": "提成", "polished": "集成" }), "VocabularySuggestionIgnore"),
        ("vocabulary_suggestion_unignore", json!({ "heard": "提成", "polished": "集成" }), "VocabularySuggestionUnignore"),
        (
            "rules_add",
            json!({ "rule": RuleDraft {
                name: "PR 编号".into(),
                kind: RuleKind::Regex,
                pattern: r"\bpr (\d+)".into(),
                replacement: "PR #$1".into(),
                case_sensitive: false,
                enabled: true,
            } }),
            "RulesAdd",
        ),
        (
            "rules_update",
            json!({ "id": RULE_ID, "rule": RuleDraft {
                name: "git push".into(),
                kind: RuleKind::Literal,
                pattern: "给他push".into(),
                replacement: "git push".into(),
                case_sensitive: true,
                enabled: false,
            } }),
            "RulesUpdate",
        ),
        ("rules_remove", json!({ "id": RULE_ID_2 }), "RulesRemove"),
        ("rules_reorder", json!({ "ids": [RULE_ID_2, RULE_ID] }), "RulesReorder"),
        (
            "rules_import",
            json!({ "toml": "version = 1\n\n[[rule]]\nname = \"git push\"\npattern = \"给他push\"\nreplacement = \"git push\"\n", "mode": ImportMode::Merge }),
            "RulesImport",
        ),
        // Scenes (docs/dictation.md §18.6): the add carries every key; the update a plain draft.
        ("scenes_add", json!({ "scene": SceneDraft::from(&scenes()[0]) }), "ScenesAdd"),
        ("scenes_update", json!({ "id": SCENE_ID_2, "scene": SceneDraft::from(&scenes()[1]) }), "ScenesUpdate"),
        ("scenes_remove", json!({ "id": SCENE_ID_2 }), "ScenesRemove"),
        ("scenes_reorder", json!({ "ids": [SCENE_ID_2, SCENE_ID, SCENE_ID_3] }), "ScenesReorder"),
        ("scenes_restore", json!({ "id": SCENE_ID_3 }), "ScenesRestore"),
        // Presets (docs/dictation.md §21): 试运行 on a saved preset and on the instruction being edited.
        ("presets_add", json!({ "preset": PresetDraft::from(&custom_presets()[0]) }), "PresetsAdd"),
        ("presets_update", json!({ "id": PRESET_ID, "preset": PresetDraft { name: "周报（短）".into(), prompt: "三句话以内。".into() } }), "PresetsUpdate"),
        ("presets_remove", json!({ "id": PRESET_ID }), "PresetsRemove"),
        ("presets_try", json!({ "id": 3, "preset": "translate", "prompt": null, "text": "明天上午十点开会" }), "PresetsTry"),
        ("settings_set_context_sharing", json!({ "appName": true, "windowTitle": false }), "SettingsSetContextSharing"),
        ("settings_set_pinned_scene", json!({ "id": "0f3f1a1e-8d4b-4c8e-9f7a-1c2d3e4f5a6b" }), "SettingsSetPinnedScene"),
        // The phone's talk button (docs/dictation.md §20.11).
        ("settings_set_phone_talk", json!({ "mode": "tap" }), "SettingsSetPhoneTalk"),
        // The local speech service (docs/dictation.md §23.6).
        ("settings_set_serve", json!({ "enabled": true, "port": 47840, "preset": "prompt", "scene": SCENE_ID }), "SettingsSetServe"),
        ("serve_copy_token", Value::Null, "ServeCopyToken"),
        ("serve_rotate_token", Value::Null, "ServeRotateToken"),
        // The local MCP service (docs/dictation.md §25).
        (
            "settings_set_mcp",
            json!({ "enabled": true, "port": 47841, "read": "full", "historyRange": "last_7_days", "write": "enable_rules" }),
            "SettingsSetMcp",
        ),
        ("mcp_copy_token", Value::Null, "McpCopyToken"),
        ("mcp_rotate_token", Value::Null, "McpRotateToken"),
        ("mcp_copy_setup", json!({ "client": "codex" }), "McpCopySetup"),
        ("mcp_undo", json!({ "id": MCP_ACTIVITY_ID }), "McpUndo"),
        // The proxy (docs/dictation.md §24): a manual one with a new password.
        (
            "settings_set_proxy",
            json!({ "mode": "manual", "server": "http://proxy.example.com:3128", "username": "alice", "noProxy": "corp.example.com,10.0.0.0/8", "password": "example-password" }),
            "SettingsSetProxy",
        ),
        ("network_refresh", Value::Null, "NetworkRefresh"),
        // docs/dictation.md §36: the user's Home Assistant with a new token for the keychain (`null`
        // keeps the saved one, `""` removes it); 测试连接 with the address being edited and the saved
        // token; the name sync.
        ("settings_set_home", json!({ "url": HOME_URL, "pipeline": HOME_PIPELINE, "token": HOME_TOKEN }), "SettingsSetHome"),
        ("home_probe", json!({ "url": HOME_URL, "token": null, "pipeline": null }), "HomeProbe"),
        ("home_sync_names", Value::Null, "HomeSyncNames"),
        // docs/dictation.md §3.6.
        ("refine_notice_close", Value::Null, "RefineNoticeClose"),
        // docs/dictation.md §3.19.
        ("refine_retired_close", Value::Null, "RefineRetiredClose"),
        ("refine_reminder", json!({ "reminder": "dismissed" }), "RefineReminder"),
        // docs/dictation.md §15.1.
        ("setup_guide_close", Value::Null, "SetupGuideClose"),
        // docs/dictation.md §40: a Star invitation shown at its moment (the other forms are the
        // bridge's unit test's); the Star's page opened, and 已关注.
        ("prompt_shown", json!({ "kind": "star", "moment": "long_use" }), "PromptShown"),
        ("star_opened", Value::Null, "StarOpened"),
        ("wechat_followed", Value::Null, "WechatFollowed"),
        // docs/dictation.md §39.5.
        ("keys_notice_dismiss", Value::Null, "KeysNoticeDismiss"),
        // docs/dictation.md §27.
        ("usage_refresh", Value::Null, "UsageRefresh"),
        ("usage_notice_dismiss", json!({ "notice": "asr_near" }), "UsageNoticeDismiss"),
        // docs/dictation.md §31: two files on Groq's Whisper, polished on Model Studio, in Chinese;
        // then one job's 取消, 重试 and 移除.
        (
            "import_add",
            json!({
                "paths": ["C:\\Users\\me\\Videos\\季度会议.mp4", "/home/me/播客.mp3"],
                "asr": { "kind": "remote", "provider": "groq", "model": "whisper-large-v3" },
                "refine": { "provider": "aliyun", "model": "qwen-plus" },
                "language": "zh"
            }),
            "ImportAdd",
        ),
        ("import_cancel", json!({ "id": IMPORT_IDS[0] }), "ImportCancel"),
        ("import_retry", json!({ "id": IMPORT_IDS[6] }), "ImportRetry"),
        ("import_remove", json!({ "id": IMPORT_IDS[5] }), "ImportRemove"),
    ]
}

/// Commands a shell answers itself, without a `UiCommand` of that name (the desktop's recorder suspends the OS
/// hotkey registration; its updater checks / downloads / installs; the phone opens its share
/// sheet). They are part of the wire contract the webview sees, so they are in the fixture, but
/// they never reach the bridge.
fn shell_only_commands() -> Vec<(&'static str, Value)> {
    vec![
        ("hotkey_capture", json!({ "active": true })),
        ("update_check", Value::Null),
        ("update_install", Value::Null),
        // docs/dictation.md §20.7: the phone's share sheet.
        ("phone_share_text", json!({ "text": "今天下午三点开会。" })),
        // docs/dictation.md §3.19: a provider's form saves its key and waits for the answer.
        ("core_commit", json!({ "command": { "command": "provider_key_set", "provider": "groq", "kind": "llm", "value": "gsk_example_not_a_real_key" } })),
    ]
}

/// `printWidth` of the repository's `oxfmt` configuration.
const PRINT_WIDTH: usize = 100;

/// serde's pretty JSON in the layout `oxfmt` (prettier rules) keeps: arrays of scalars that fit on
/// one line are inline, everything else stays one item per line. Keeps the checked-in fixture both
/// byte-identical to this test's output and clean under `pnpm -r run format:check`.
fn oxfmt_style(pretty: &str) -> String {
    let lines: Vec<&str> = pretty.lines().collect();
    let mut out: Vec<String> = Vec::with_capacity(lines.len());
    let mut i = 0;
    while i < lines.len() {
        let line = lines[i];
        let indent = line.len() - line.trim_start().len();
        if line.ends_with('[')
            && let Some(end) = (i + 1..lines.len()).find(|&j| lines[j].len() - lines[j].trim_start().len() == indent && lines[j].trim_start().starts_with(']'))
        {
            let items = &lines[i + 1..end];
            let scalar = !items.is_empty() && items.iter().all(|l| !l.trim().starts_with(['{', '[']) && !l.trim_end().ends_with(['{', '[']));
            let joined = format!("{line}{}{}", items.iter().map(|l| l.trim()).collect::<Vec<_>>().join(" "), lines[end].trim_start());
            if scalar && joined.len() <= PRINT_WIDTH {
                out.push(joined);
                i = end + 1;
                continue;
            }
        }
        out.push(line.to_owned());
        i += 1;
    }
    let mut text = out.join("\n");
    text.push('\n');
    text
}

fn pretty<T: Serialize>(value: &T) -> String {
    oxfmt_style(&serde_json::to_string_pretty(value).expect("fixture value serializes"))
}

#[test]
fn oxfmt_style_inlines_only_short_scalar_arrays() {
    let input = "{\n  \"a\": [\n    1,\n    2\n  ],\n  \"b\": [\n    {\n      \"c\": 1\n    }\n  ],\n  \"d\": []\n}\n";
    assert_eq!(oxfmt_style(input), "{\n  \"a\": [1, 2],\n  \"b\": [\n    {\n      \"c\": 1\n    }\n  ],\n  \"d\": []\n}\n");
    let long = format!("[\n  \"{}\",\n  \"{}\"\n]\n", "x".repeat(60), "y".repeat(60));
    assert_eq!(oxfmt_style(&long), long, "over the print width stays one item per line");
}

/// Git for Windows checks text files out with CRLF by default (`core.autocrlf=true`); the fixtures
/// are compared byte for byte, so `.gitattributes` pins LF for every text file. Without it the
/// three fixture tests failed on a native Windows checkout (2026-09-26).
#[test]
fn regression_text_files_check_out_with_lf_on_every_os() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.gitattributes");
    let attributes = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    assert!(attributes.lines().any(|l| l.split_whitespace().eq(["*", "text=auto", "eol=lf"])), "{attributes}");
    for name in [STATE_FILE, EVENTS_FILE, COMMANDS_FILE, BUILTIN_SCENES_FILE, MCP_SETUP_FILE, DIFF_FILE, VOCABULARY_SUGGESTIONS_FILE] {
        let fixture = std::fs::read_to_string(fixtures_dir().join(name)).unwrap();
        assert!(!fixture.contains('\r'), "{name} has CRLF line endings");
    }
}

/// Write in update mode; otherwise compare byte-for-byte and point at the first differing line.
fn check_fixture(name: &str, expected: &str) {
    let path = fixtures_dir().join(name);
    if std::env::var_os(UPDATE_ENV).is_some() {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, expected).unwrap();
        return;
    }
    let actual = std::fs::read_to_string(&path)
        .unwrap_or_else(|e| panic!("{}: {e}; run {UPDATE_ENV}=1 cargo test -p voltip-tauri-bridge --test contract", path.display()));
    // A CRLF checkout differs on every line yet compares equal line by line: say so instead of
    // calling the fixture stale (regenerating it would not help).
    assert!(
        !actual.contains('\r') || actual.replace("\r\n", "\n") != expected,
        "{} was checked out with CRLF line endings; .gitattributes pins LF (re-checkout: git rm -r --cached . && git reset --hard)",
        path.display()
    );
    if actual != expected {
        let line = actual.lines().zip(expected.lines()).position(|(a, e)| a != e).map_or(actual.lines().count().min(expected.lines().count()) + 1, |i| i + 1);
        let got = actual.lines().nth(line - 1).unwrap_or("<eof>");
        let want = expected.lines().nth(line - 1).unwrap_or("<eof>");
        panic!(
            "{} is stale (first difference at line {line}):\n  fixture: {got}\n  rust:    {want}\nrun {UPDATE_ENV}=1 cargo test -p voltip-tauri-bridge --test contract and commit the result",
            path.display()
        );
    }
}

#[test]
fn state_fixture_matches_serde_output() {
    let state = full_state();
    let text = pretty(&state);
    check_fixture(STATE_FILE, &text);
    let back: UiState = serde_json::from_str(&text).unwrap();
    assert_eq!(back, state, "UiState must round-trip through its own JSON");
    let json: Value = serde_json::from_str(&text).unwrap();
    assert_eq!(json["identity"]["public_key"], Value::String(DESKTOP_KEY.to_hex()), "keys are lower-case hex on the wire");
    assert_eq!(json["pairing"]["state"]["state"], "awaiting_verification");
    assert_eq!(json["devices"][0]["connection"], json!({ "state": "online" }));
    assert_eq!(json["dictation"]["phase"]["phase"], "done");
    assert_eq!(json["dictation"]["session"], 7);
    assert_eq!(json["history_recent"][1]["outcome"]["kind"], "clipboard");
    // Recognition on the built-in service (no host on the wire), clean-up on Groq with the user's key.
    assert_eq!(json["engines"]["asr_provider"], "builtin");
    assert_eq!(json["engines"]["asr_host"], "", "the built-in host is never shown");
    assert_eq!(json["engines"]["asr_ready"], true);
    assert_eq!((json["engines"]["llm_provider"].as_str(), json["engines"]["refine_host"].as_str()), (Some("groq"), Some("api.groq.com")));
    assert_eq!(json["engines"]["refine_model"], "openai/gpt-oss-20b");
    let providers = json["engines"]["providers"].as_array().unwrap();
    let card = |id: &str| providers.iter().find(|p| p["id"] == id).unwrap_or_else(|| panic!("{id} card"));
    assert_eq!(card("groq")["llm"]["key"], json!({ "set": true, "source": "user" }));
    assert_eq!(card("groq")["asr"]["key"], json!({ "set": true, "source": "user" }), "one key for both of a vendor's services");
    assert_eq!(card("builtin")["asr"]["key"], json!({ "set": true, "source": "builtin" }));
    assert!(card("builtin")["asr"].get("base_url").is_none(), "no endpoint for the built-in card");
    assert_eq!(card("custom")["asr"]["base_url"], "https://asr.example.test");
    assert_eq!(json["settings"]["engines"]["inject"], "paste");
    assert_eq!(json["settings"]["locale"], "zh-cn", "kebab-case on the wire");
    assert_eq!(json["settings"]["auto_update"], true);
    assert_eq!(json["update"]["state"], "available");
    assert_eq!(json["settings"]["engines"]["asr_provider"], "builtin");
    assert_eq!(json["engines"]["local_ready"], false);
    // docs/dictation.md §3.5, §11.10: with the sample's ledger (§3.14) this device's model stands
    // in for the built-in service, so the streaming modes run whole and the built-in service does
    // not preview (2026-11-24, the user's decision); the installed streaming model shows its words.
    // Before, the built-in service's preview went on through the chain and named the stand-in;
    // changed on purpose, `preview_provider` stays on the wire in the events fixture.
    assert_eq!(json["engines"]["live_ready"], false, "a fallback model standing in for the built-in service pauses the streaming modes");
    assert_eq!(
        (json["engines"]["live_source"].as_str(), json["engines"]["preview_source"].as_str(), json["engines"].get("preview_provider")),
        (Some("local"), Some("local"), None)
    );
    assert_eq!((json["settings"]["engines"]["provider_preview"].as_bool(), json["settings"]["engines"]["local_preview"].as_bool()), (Some(true), Some(true)));
    assert!(json["settings"]["engines"].get("live_preview").is_none(), "the single switch is not written any more");
    assert!(json["engines"].get("local_model").is_none(), "None is omitted for remote recognition");
    assert_eq!(json["models"].as_array().map(Vec::len), Some(5), "the library is never empty in the sample state");
    // docs/dictation.md §10.10: a model under terms says which and whether they were agreed to;
    // one under none carries no `terms` at all.
    assert_eq!(json["models"][4]["id"], MEDASR_ID);
    assert_eq!(json["models"][4]["terms"], json!({ "kind": "hai_def", "accepted": false }));
    assert_eq!(json["models"][4]["capabilities"], json!(["offline", "whole_take_only"]));
    assert!(json["models"][0].get("terms").is_none(), "None is omitted");
    assert_eq!(json["models"][0]["state"]["kind"], "installed");
    assert_eq!(json["models"][0]["active"], true);
    assert_eq!(json["models"][0]["tier"], "balanced");
    assert_eq!(json["models"][0]["capabilities"], json!(["offline"]));
    assert_eq!(json["models"][2]["state"], json!({ "kind": "downloading", "received": 104857600, "total": 227330205, "file": "model.int8.onnx" }));
    assert_eq!(json["models"][3]["capabilities"], json!(["streaming"]));
    assert_eq!(json["models"][3]["tier"], "streaming");
    assert_eq!(json["models"][3]["active"], false, "the streaming model is never the active (final-text) model");
    // docs/dictation.md §16 / §17.
    assert_eq!(json["dictionary"][1]["source"], json!({ "kind": "history", "history_id": HISTORY_ID }));
    assert_eq!(json["dictionary"][0]["heard_as"], json!(["fetch user", "费驰优瑟"]));
    assert_eq!(json["rules"][1]["kind"], "regex");
    assert_eq!(json["rules"][1]["case_sensitive"], false);
    assert_eq!(json["history_recent"][0]["vocabulary"]["rules"][0], json!({ "id": RULE_ID_2, "count": 2 }));
    assert!(json["history_recent"][1].get("vocabulary").is_none(), "None is omitted");
    assert_eq!(json["settings"]["engines"]["chinese_script"], "simplified");
    // docs/dictation.md §19.
    assert_eq!(json["settings"]["edit_hotkey"], "Ctrl+Alt+E");
    assert_eq!(json["dictation"]["kind"], "dictation");
    assert_eq!(json["hotkey"]["edit_registered"], "Ctrl+Alt+E");
    assert_eq!(json["history_recent"][2]["kind"], "edit");
    assert_eq!(json["history_recent"][2]["edit"], json!({ "instruction": EDIT_INSTRUCTION, "selection": EDIT_SELECTION }));
    assert!(json["history_recent"][0].get("edit").is_none(), "None is omitted");
    assert_eq!(json["history_recent"][0]["kind"], "dictation");
    // docs/dictation.md §18.
    assert_eq!(json["settings"]["context_sharing"], json!({ "app_name": false, "window_title": true }));
    assert_eq!(json["scenes"][0]["match"]["title_contains"], json!(["Pull request"]));
    assert_eq!(json["scenes"][0]["overrides"]["refine_preset"], "formal");
    assert_eq!(json["scenes"][1]["overrides"], json!({ "refine_preset": "punctuation" }), "unset overrides are absent");
    assert_eq!(json["dictation"]["context"]["scene"]["name"], "代码评审");
    assert_eq!(json["history_recent"][0]["app"], json!({ "id": "code", "name": "Code" }));
    assert!(json["history_recent"][1].get("app").is_none() && json["history_recent"][1].get("scene").is_none(), "None is omitted");
    // docs/dictation.md §21: presets are strings (a built-in name or a UUID) wherever they appear.
    assert_eq!(json["settings"]["engines"]["refine_preset"], PRESET_ID);
    assert_eq!(json["presets"][0]["id"], PRESET_ID);
    assert_eq!(json["presets"][0]["name"], "周报");
    assert_eq!(json["history_recent"][0]["preset"], json!({ "id": "formal", "name": "书面语" }));
    assert!(json["history_recent"][1].get("preset").is_none() && json["dictation"].get("preset").is_none(), "None is omitted");
    // docs/dictation.md §36: the home chord and the user's Home Assistant in the settings, the
    // chord registered with the session's command for it, whether the token is saved and how the
    // name sync went; the token itself is nowhere.
    assert_eq!(json["settings"]["home_hotkey"], "Ctrl+Alt+H");
    assert_eq!(json["settings"]["home"], json!({ "url": HOME_URL, "pipeline": HOME_PIPELINE }));
    assert_eq!(
        (json["hotkey"]["home_registered"].as_str(), json["hotkey"]["capabilities"]["home_toggle_command"].as_str()),
        (Some("Ctrl+Alt+H"), Some("voltip-desktop --home-toggle"))
    );
    assert_eq!(json["home"], json!({ "token_saved": true, "names_count": 42, "synced_at_ms": AT_MS, "error": "unreachable" }));
    assert!(!text.contains(HOME_TOKEN));
}

#[test]
fn events_fixture_covers_every_variant_and_matches_serde_output() {
    let events = all_events();
    let tags: std::collections::BTreeSet<&str> = events.iter().map(event_tag).collect();
    for tag in ALL_EVENT_TAGS {
        assert!(tags.contains(tag), "events fixture lacks a `{tag}` event");
    }
    for event in &events {
        let text = serde_json::to_string(event).unwrap_or_else(|e| panic!("{} does not serialize as a tagged event: {e}", event_tag(event)));
        let json: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(json["type"], event_tag(event), "{text}");
    }
    let text = pretty(&events);
    check_fixture(EVENTS_FILE, &text);
    let back: Vec<UiEvent> = serde_json::from_str(&text).unwrap();
    assert_eq!(back, events, "every UiEvent must round-trip through its own JSON");
    // Every `ModelInstallState` variant is represented somewhere in the `models` events.
    let kinds: std::collections::BTreeSet<String> = events
        .iter()
        .filter_map(|e| if let UiEvent::Models { models } = e { Some(models) } else { None })
        .flatten()
        .map(|m| serde_json::to_value(&m.state).unwrap()["kind"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(kinds, ["not_installed", "downloading", "verifying", "installed", "failed", "import_incomplete"].map(String::from).into_iter().collect());
    // On-device recognition shows on the engines events too.
    let local: Vec<&UiEvent> = events.iter().filter(|e| matches!(e, UiEvent::Engines(s) if s.asr_provider == ProviderId::Local)).collect();
    assert_eq!(local.len(), 2);
    for e in local {
        let json = serde_json::to_value(e).unwrap();
        assert_eq!(json["asr_host"], "");
        assert_eq!(json["local_model"], PARAFORMER_ID);
    }
    // The live preview (docs/dictation.md §11) is sampled in every shape the pill discriminates on.
    let listening: Vec<Value> = events
        .iter()
        .filter(|e| matches!(e, UiEvent::Dictation(s) if matches!(s.phase, DictationPhase::Listening { .. })))
        .map(|e| serde_json::to_value(e).unwrap()["phase"].clone())
        .collect();
    // The dictation's six shapes, then the voice edit's (docs/dictation.md §19), the home take's
    // (§36), the one of a held lone key (§13.1), the translation's and the question's (§39).
    assert_eq!(listening.len(), 11);
    assert_eq!(listening[5].get("context"), None, "the context sits next to the phase, not inside it");
    assert_eq!(listening[4]["live"]["injected"], 1, "live_inject counts the pasted sentences");
    assert_eq!(listening[1]["live"]["injected"], 0);
    assert_eq!(listening[0]["ready"], false);
    assert_eq!(listening[0]["locked"], false, "the lock flag is always on the wire");
    assert_eq!(listening[3]["locked"], true);
    assert!(listening[0].get("live").is_none(), "no preview while the device opens");
    assert_eq!(listening[1]["ready"], true);
    assert_eq!(listening[1]["live"]["committed"][0]["text"], LIVE_COMMITTED);
    assert_eq!(listening[1]["live"]["committed"][0]["end_ms"], 1480);
    assert_eq!(listening[1]["live"]["current"], LIVE_CURRENT);
    assert!(listening[1]["live"].get("degraded").is_none(), "None is omitted");
    assert!(listening[2]["live"]["degraded"].as_str().is_some_and(|d| d.contains("overrun")));
    let previews: Vec<Option<&str>> = events
        .iter()
        .filter_map(|e| match e {
            UiEvent::Dictation(DictationStatus { phase: DictationPhase::Processing { preview, .. }, .. }) => Some(preview.as_deref()),
            _ => None,
        })
        .collect();
    assert_eq!(
        previews,
        vec![
            Some("把 fetchUser 改成 async，然后加上错误"),
            Some("把 fetchUser 改成 async，然后加上错误"),
            None,
            Some("把 fetchUser 改成 async，然后加上错误"),
            None,
            None,
            Some(EDIT_INSTRUCTION),
            // docs/dictation.md §36: the command heard, while Home Assistant answers.
            Some(HOME_HEARD),
            // §39.11: selected text is translated without anything said.
            None
        ]
    );
    // docs/dictation.md §18.6: the context rides next to the phase; a take without a scene omits it.
    let contexts: Vec<Value> = events
        .iter()
        .filter_map(|e| if let UiEvent::Dictation(s) = e { s.context.as_ref().map(|_| serde_json::to_value(e).unwrap()["context"].clone()) } else { None })
        .collect();
    assert_eq!(contexts.len(), 3);
    assert_eq!(contexts[0]["scene"]["name"], "代码评审");
    assert_eq!(contexts[1], json!({ "app": { "id": "winword", "name": "WINWORD" } }));
    assert_eq!(contexts[2], json!({ "app": { "id": "slack", "name": "Slack" } }), "an edit take names its app, never a scene (§19)");
    // §12 on the wire: the `finalizing` stage, `done` with its mode / segments / live_error (absent
    // for a plain whole take), `cancelled` with `injected_chars`, and the effective output mode.
    let phases: Vec<Value> =
        events.iter().filter_map(|e| if let UiEvent::Dictation(s) = e { Some(serde_json::to_value(s).unwrap()["phase"].clone()) } else { None }).collect();
    assert!(phases.iter().any(|p| p["phase"] == "processing" && p["stage"] == "finalizing"), "{phases:?}");
    let dones: Vec<&Value> = phases.iter().filter(|p| p["phase"] == "done").collect();
    assert_eq!(dones.len(), 9);
    // §12, §14.3 (2026-11-23): 边说边输入 after a window switch carries what was copied; others omit it.
    assert_eq!(dones.iter().filter(|d| d.get("rest").is_some()).count(), 1);
    assert!(dones.iter().any(|d| d["mode"] == "live_inject" && d["rest"] == "今天天气很好。"), "{dones:?}");
    assert_eq!(dones[0]["mode"], "whole_take");
    assert!(dones[0].get("segments").is_none() && dones[0].get("live_error").is_none(), "None is omitted: {}", dones[0]);
    // docs/dictation.md §28: the insert check rides on `done`, and an unchecked take omits it.
    assert_eq!(dones[0]["check"], "written");
    assert!(dones[1].get("check").is_none(), "{}", dones[1]);
    // §14.3 and §14.9: why a requested paste left the text on the clipboard.
    assert_eq!((&dones[1]["via"], &dones[1]["clipboard_code"]), (&json!("clipboard"), &json!("target_changed")));
    assert_eq!((&dones[2]["via"], &dones[2]["clipboard_code"]), (&json!("clipboard"), &json!("remote_denied")));
    assert_eq!((&dones[7]["via"], &dones[7]["clipboard_code"]), (&json!("clipboard"), &json!("remote_unavailable")));
    assert_eq!(dones[3]["check"], "not_written");
    assert_eq!(dones[4]["mode"], "streaming_final");
    assert_eq!(dones[4]["segments"][1]["text"], "然后加上错误处理");
    assert_eq!(dones[4]["segments"][1]["end_ms"], 3200);
    assert_eq!(dones[5]["mode"], "whole_take");
    assert!(dones[5]["live_error"].as_str().is_some_and(|e| e.starts_with("open:")));
    let cancelled: Vec<&Value> = phases.iter().filter(|p| p["phase"] == "cancelled").collect();
    assert_eq!(cancelled.iter().map(|c| c["injected_chars"].as_u64().unwrap()).collect::<Vec<_>>(), vec![0, LIVE_COMMITTED.chars().count() as u64]);
    let modes: std::collections::BTreeSet<&str> =
        events.iter().filter_map(|e| if let UiEvent::Engines(s) = e { Some(s.effective_output_mode.as_str()) } else { None }).collect();
    assert_eq!(modes, ["whole_take", "streaming_final", "live_inject"].into_iter().collect());
    let history_modes: Vec<&str> =
        events.iter().filter_map(|e| if let UiEvent::History { recent, .. } = e { Some(recent) } else { None }).flatten().map(|h| h.mode.as_str()).collect();
    assert!(history_modes.contains(&"live_inject") && history_modes.contains(&"whole_take"), "{history_modes:?}");
    let processing_json = serde_json::to_value(
        &events[events
            .iter()
            .position(|e| matches!(e, UiEvent::Dictation(DictationStatus { phase: DictationPhase::Processing { preview: None, .. }, .. })))
            .unwrap()],
    )
    .unwrap();
    assert!(processing_json["phase"].get("preview").is_none(), "None is omitted: {processing_json}");
    // Every model capability and tier the settings dialog groups by.
    let (mut tiers, mut capabilities) = (std::collections::BTreeSet::new(), std::collections::BTreeSet::new());
    for m in events.iter().filter_map(|e| if let UiEvent::Models { models } = e { Some(models) } else { None }).flatten() {
        tiers.insert(m.tier.clone());
        capabilities.extend(m.capabilities.iter().cloned());
    }
    assert_eq!(tiers, ["balanced", "light", "medical", "streaming"].map(String::from).into_iter().collect());
    assert_eq!(capabilities, ["offline", "streaming", "whole_take_only"].map(String::from).into_iter().collect());
    // docs/dictation.md §19 on the wire: every status says its kind; the edit samples say `edit`,
    // the home take's `home` (§36), `translate`, `ask` and `translate_selection` theirs (§39); every failure code is sampled; the switched-off edit hotkey is
    // an explicit `null`.
    let kinds: std::collections::BTreeSet<String> = events
        .iter()
        .filter_map(|e| if let UiEvent::Dictation(_) = e { Some(serde_json::to_value(e).unwrap()["kind"].as_str().unwrap().to_owned()) } else { None })
        .collect();
    assert_eq!(kinds, TakeKind::ALL.map(|kind| kind.as_str().to_owned()).into_iter().collect());
    let codes: std::collections::BTreeSet<String> = phases.iter().filter(|p| p["phase"] == "failed").map(|p| p["code"].as_str().unwrap().to_owned()).collect();
    for code in [
        "no_selection",
        "selection_too_long",
        "selection",
        "edit_unavailable",
        "edit_in_terminal",
        "home_unavailable",
        "home",
        "translate",
        "translate_unavailable",
        "ask_unavailable",
    ] {
        assert!(codes.contains(code), "events fixture lacks the `{code}` failure");
    }
    let settings_json: Vec<Value> = events.iter().filter(|e| matches!(e, UiEvent::Settings(_))).map(|e| serde_json::to_value(e).unwrap()).collect();
    assert_eq!(settings_json[0]["edit_hotkey"], "Ctrl+Alt+E");
    assert_eq!(settings_json[1]["edit_hotkey"], Value::Null, "switched off is serialised, not omitted");

    // docs/dictation.md §3.19 on the wire: the notice with its scenes, then gone; the clean-up and
    // its row among the fallback models name why they cannot run.
    assert_eq!((settings_json[0].get("refine_retired_seen"), &settings_json[1]["refine_retired_seen"]), (None, &json!(true)));
    assert_eq!((settings_json[0].get("refine_reminder"), &settings_json[1]["refine_reminder"]), (None, &json!("reminded")));
    let closing: Vec<Value> =
        events.iter().filter(|e| matches!(e, UiEvent::RefineClosing { .. })).map(|e| serde_json::to_value(e).unwrap()["closing"].clone()).collect();
    let on = "2027-01-15";
    assert_eq!(closing, [json!({ "closes_on": on, "due": true, "reminder": "card" }), json!({ "closes_on": on, "due": false }), Value::Null]);
    // docs/dictation.md §15.1: only a new install's settings name the guide that is still to open.
    assert_eq!((settings_json[0].get("setup_guide_pending"), &settings_json[1]["setup_guide_pending"]), (None, &json!(true)));
    // docs/dictation.md §39.5: that the translation and the assistant had keys, said once they did, and
    // the notice of keys an update gave.
    assert_eq!((settings_json[0].get("mode_keys_given"), &settings_json[1]["mode_keys_given"]), (None, &json!(true)));
    assert_eq!((settings_json[0].get("keys_notice"), &settings_json[1]["keys_notice"]), (None, &json!(true)));
    let retired: Vec<Value> =
        events.iter().filter(|e| matches!(e, UiEvent::RefineRetired { .. })).map(|e| serde_json::to_value(e).unwrap()["notice"].clone()).collect();
    assert_eq!(retired, [json!({ "scenes": 0 }), Value::Null]);
    let engines = events.iter().filter(|e| matches!(e, UiEvent::Engines(_))).map(|e| serde_json::to_value(e).unwrap());
    let stopped: Vec<Value> = engines.filter(|e| e["refine_issue"] == "builtin_retired").collect();
    assert_eq!((stopped.len(), &stopped[0]["asr_ready"], stopped[0].get("llm_provider")), (1, &json!(true), None));
    assert_eq!(stopped[0]["llm_fallback"]["models"][0]["issue"], "builtin_retired");
    let hotkeys: Vec<Value> = events.iter().filter(|e| matches!(e, UiEvent::Hotkey(_))).map(|e| serde_json::to_value(e).unwrap()).collect();
    assert_eq!((hotkeys[0]["edit_registered"].as_str(), hotkeys[1]["edit_error"].as_str().is_some()), (Some("Ctrl+Alt+E"), true));

    // docs/dictation.md §36 on the wire. The home chord and the address are in the settings, the
    // token never; an unassigned chord and no Home Assistant leave both out.
    assert_eq!(
        (settings_json[0]["home_hotkey"].as_str(), &settings_json[0]["home"]),
        (Some("Ctrl+Alt+H"), &json!({ "url": HOME_URL, "pipeline": HOME_PIPELINE }))
    );
    assert!(settings_json[2].get("home_hotkey").is_none(), "unassigned is omitted: {}", settings_json[2]);
    assert_eq!(settings_json[2]["home"], json!({}), "nothing set up");
    // The chord registered, refused for being another one's, and blocked on pure Wayland with the
    // command the compositor runs instead; the session's command for it.
    assert_eq!(hotkeys[0]["home_registered"], "Ctrl+Alt+H");
    assert!(hotkeys[0].get("home_error").is_none() && hotkeys[1].get("home_registered").is_none(), "None is omitted");
    assert!(hotkeys[2]["home_error"].as_str().is_some_and(|e| e.contains("`voltip-desktop --home-toggle`")), "{}", hotkeys[2]);
    assert_eq!(hotkeys[0]["capabilities"]["home_toggle_command"], "voltip-desktop --home-toggle");
    // The token's presence and the name sync, with every kind of failure.
    let homes: Vec<Value> = events.iter().filter(|e| matches!(e, UiEvent::Home(_))).map(|e| serde_json::to_value(e).unwrap()).collect();
    assert_eq!(homes[0], json!({ "type": "home", "token_saved": true, "names_count": 42, "synced_at_ms": AT_MS }));
    assert_eq!(homes[1], json!({ "type": "home", "token_saved": false, "names_count": 0 }), "None is omitted");
    let failures: Vec<&str> = homes.iter().filter_map(|h| h["error"].as_str()).collect();
    assert_eq!(failures, ["unreachable", "timeout", "tls", "not_home_assistant", "auth", "pipeline_not_found", "protocol"]);
    // 测试连接's answers: tagged by `result`, with what the client saw; every reason sampled.
    let probes: Vec<Value> = events.iter().filter(|e| matches!(e, UiEvent::HomeProbe(_))).map(|e| serde_json::to_value(e).unwrap()).collect();
    assert_eq!(probes[0], json!({ "type": "home_probe", "result": "ok", "version": "2026.11.3", "latency_ms": 86 }));
    assert!(probes[1].get("version").is_none(), "None is omitted: {}", probes[1]);
    assert_eq!(probes[2], json!({ "type": "home_probe", "result": "failed", "reason": "auth", "detail": "auth_invalid" }));
    let reasons: std::collections::BTreeSet<&str> = probes.iter().filter_map(|p| p["reason"].as_str()).collect();
    assert_eq!(reasons.len(), home_probe_failures().len(), "{reasons:?}");
    // The take: its wait for Home Assistant is a stage of its own; the answers carry their kind
    // (Home Assistant's code with an error), its sentence, what it acted on and what it could not,
    // the question it asks back, and leave out what is empty; the timeline has the home step.
    assert!(phases.iter().any(|p| p["phase"] == "processing" && p["stage"] == "commanding"), "{phases:?}");
    let answers: Vec<&Value> = phases.iter().filter(|p| p["phase"] == "answered").collect();
    assert_eq!(
        answers.iter().map(|a| a["answer"]["kind"]["type"].as_str().unwrap()).collect::<Vec<_>>(),
        ["action_done", "query_answer", "error", "action_done", "query_answer", "unknown"]
    );
    assert_eq!((answers[0]["text"].as_str(), answers[0]["raw_text"].as_str()), (Some(HOME_COMMAND), Some(HOME_HEARD)), "the dictionary corrected it");
    assert_eq!(answers[0]["answer"]["success"][1], json!({ "name": "吸顶灯", "kind": "entity", "id": "light.living_room" }));
    assert_eq!(answers[0]["timing"]["home_ms"], 420);
    assert!(answers[0].get("via").is_none() && answers[0].get("chars").is_none(), "nothing was typed: {}", answers[0]);
    assert!(answers[1]["answer"].get("success").is_none() && answers[1]["answer"].get("failed").is_none(), "empty lists are omitted");
    assert!(answers[1]["answer"].get("continue_conversation").is_none() && answers[1].get("timing").is_none(), "{}", answers[1]);
    assert_eq!(answers[2]["answer"]["kind"], json!({ "type": "error", "code": "no_valid_targets" }));
    assert_eq!(answers[3]["answer"]["failed"][1], json!({ "name": "书房", "kind": "area" }), "a target without an id omits it");
    assert_eq!(answers[4]["answer"]["continue_conversation"], true);
    assert!(answers[5]["answer"].get("speech").is_none(), "Home Assistant said nothing: {}", answers[5]);

    // docs/dictation.md §39 on the wire: a question's answer, whole and cut off; that the question
    // is about a selection; the entries of a translation and of both kinds of answer; the second
    // keys with where they work; the keys nobody assigned left out.
    let replies: Vec<&Value> = phases.iter().filter(|p| p["phase"] == "replied").collect();
    assert_eq!(replies[0], &json!({ "phase": "replied", "question": ASK_QUESTION, "text": ASK_ANSWER }));
    assert_eq!(replies[2], &json!({ "phase": "replied", "question": ASK_QUESTION, "text": ASK_ANSWER, "replacement": true }));
    assert_eq!(replies[1]["truncated"], true);
    let statuses: Vec<Value> = events.iter().filter(|e| matches!(e, UiEvent::Dictation(_))).map(|e| serde_json::to_value(e).unwrap()).collect();
    assert_eq!(statuses.iter().filter(|s| s["has_selection"] == true).count(), 1, "omitted when false");
    let entries: Vec<Value> = events
        .iter()
        .filter_map(|e| if let UiEvent::History { recent, .. } = e { Some(recent) } else { None })
        .flatten()
        .filter(|e| matches!(e.kind, TakeKind::Translate | TakeKind::Ask | TakeKind::TranslateSelection))
        .map(|e| serde_json::to_value(e).unwrap())
        .collect();
    assert_eq!((entries[0]["kind"].as_str(), entries[0]["output_language"].as_str()), (Some("translate"), Some("en")));
    assert_eq!((entries[1]["kind"].as_str(), &entries[1]["outcome"]), (Some("ask"), &json!({ "kind": "answered" })));
    assert_eq!(entries[2]["outcome"]["kind"], "inserted");
    // docs/dictation.md §39.11: the translation of a selection, on the card and in the history.
    let shown = json!({ "phase": "replied", "question": SELECTED_TEXT, "text": SELECTED_TRANSLATED, "replacement": true, "language": "zh" });
    assert_eq!(replies[3], &shown);
    assert_eq!((entries[3]["kind"].as_str(), entries[3]["asr_model"].as_str()), (Some("translate_selection"), Some("")));
    assert!(entries[3].get("asr_provider").is_none_or(Value::is_null), "{}", entries[3]);
    assert_eq!(settings_json[0]["translate_targets"], json!(["en", "zh", "ja"]));
    assert_eq!((settings_json[0]["translate_combo"].as_str(), settings_json[0]["ask_combo"].as_str()), (Some("right_shift"), Some("space")));
    assert_eq!(settings_json[0]["overlay_style"]["color"], "#0a84ff");
    for unset in ["translate_combo", "ask_combo", "translate_hotkey", "ask_hotkey", "translate_selection_combo", "translate_selection_hotkey", "overlay_style"]
    {
        assert!(settings_json[2].get(unset).is_none(), "{unset}: {}", settings_json[2]);
    }
    assert_eq!(hotkeys[0]["capabilities"]["solo_combos"], json!(["space", "left_shift", "right_shift", "right_ctrl", "comma", "period", "slash"]));
    assert_eq!((&hotkeys[1]["capabilities"]["solo_combos"], &hotkeys[1]["capabilities"]["altgr"]), (&json!([]), &json!(true)));
}

#[test]
fn commands_fixture_is_the_wire_form_and_parses_into_every_variant() {
    let commands = all_commands();
    let mut entries: Vec<Value> = commands.iter().map(|(name, args, _)| json!({ "name": name, "args": args })).collect();
    entries.extend(shell_only_commands().iter().map(|(name, args)| json!({ "name": name, "args": args })));
    check_fixture(COMMANDS_FILE, &pretty(&entries));

    let mut seen = std::collections::BTreeSet::new();
    for (name, args, expected) in &commands {
        // `invoke(name, args)` on the webview becomes the tagged form the bridge understands.
        let mut tagged = match args {
            Value::Null => serde_json::Map::new(),
            Value::Object(map) => map.clone(),
            other => panic!("{name}: args must be an object or null, got {other}"),
        };
        tagged.insert("command".into(), Value::String((*name).to_owned()));
        let cmd: UiCommand = serde_json::from_value(Value::Object(tagged)).unwrap_or_else(|e| panic!("{name}: {e}"));
        assert_eq!(command_variant(&cmd), *expected, "{name}");
        cmd.clone().into_core().unwrap_or_else(|e| panic!("{name}: {e}"));
        seen.insert(*expected);
    }
    // Every variant of `UiCommand` has an entry (the list above is exhaustive by `command_variant`).
    for variant in [
        "PairingStart",
        "PairingJoinCode",
        "PairingJoinTicket",
        "PairingConfirm",
        "PairingReject",
        "PairingCancel",
        "PairingReset",
        "DeviceForget",
        "DeviceRename",
        "SendText",
        "SettingsSetRelay",
        "SettingsSetTheme",
        "SettingsSetSystemThemePair",
        "SettingsSetHotkey",
        "SettingsSetEditHotkey",
        "SettingsSetCopyLastHotkey",
        "SettingsSetLearnHotkey",
        "SettingsSetHomeHotkey",
        "SettingsSetSoloKey",
        "SettingsSetModeKeys",
        "SettingsApplyRecommendedKeys",
        "SettingsSetTranslateTargets",
        "TranslateTargetSet",
        "TakeSwitchKind",
        "SettingsSetOverlayStyle",
        "SettingsSetMicrophone",
        "SettingsSetRecording",
        "SettingsSetLocale",
        "SettingsSetAutoUpdate",
        "SettingsSetHistory",
        "SettingsSetOverlay",
        "PhoneTakeStart",
        "PhoneTakeStop",
        "PhoneTakeCancel",
        "PhoneTextSend",
        "SentTextsClear",
        "SettingsSetPairingAlwaysOn",
        "RelayReconnect",
        "DevicesRefresh",
        "ConnectivityCheck",
        "DictationStart",
        "DictationStop",
        "DictationCancel",
        "DictationDismiss",
        "LearnNoticeAccept",
        "LearnNoticeUndo",
        "LearnNoticeDismiss",
        "LearnNoticeKeep",
        "HotkeyEdge",
        "SettingsSetActivation",
        "SettingsSetEngines",
        "SettingsPatchEngines",
        "ProviderKeySet",
        "ProviderProbe",
        "ProviderModelsRefresh",
        "HistoryDelete",
        "HistoryClear",
        "HistoryStar",
        "HistoryClearCorrected",
        "ModelDownload",
        "ModelCancel",
        "ModelRemove",
        "ModelTermsAccept",
        "DictionaryAdd",
        "DictionaryUpdate",
        "DictionaryRemove",
        "DictionaryReorder",
        "VocabularySuggestionIgnore",
        "VocabularySuggestionUnignore",
        "RulesAdd",
        "RulesUpdate",
        "RulesRemove",
        "RulesReorder",
        "RulesImport",
        "ScenesAdd",
        "ScenesUpdate",
        "ScenesRemove",
        "ScenesReorder",
        "SettingsSetContextSharing",
        "SettingsSetBackup",
        "BackupFolderReset",
        "BackupNoticeDismiss",
        "SettingsSetMcp",
        "McpCopyToken",
        "McpRotateToken",
        "McpCopySetup",
        "McpUndo",
        "ImportAdd",
        "ImportCancel",
        "ImportRetry",
        "ImportRemove",
        "SettingsSetHome",
        "HomeProbe",
        "HomeSyncNames",
        "SetupGuideClose",
        "KeysNoticeDismiss",
        "PromptShown",
        "StarOpened",
        "WechatFollowed",
    ] {
        assert!(seen.contains(variant), "commands fixture lacks {variant}");
    }
    // The secret values travel in a command only; no fixture event or state may carry them (the
    // Home Assistant token: docs/dictation.md §36).
    for secret in ["gsk_example_not_a_real_key", HOME_TOKEN] {
        assert!(!pretty(&full_state()).contains(secret), "{secret}");
        assert!(!pretty(&all_events()).contains(secret), "{secret}");
    }
    assert!(pretty(&all_commands()).contains(HOME_TOKEN), "settings_set_home carries the token to the keychain");
}

/// The built-in scenes (§18.10) as the preview's in-memory backend fills them in: each category's
/// defaults on the three desktops and on a phone (no applications, user decision 2026-10-01), and
/// its term pack (`@voltip/shared/mock` reads this file).
#[test]
fn builtin_scenes_fixture_matches_the_core() {
    let rows: Vec<Value> = BuiltinScene::ALL
        .into_iter()
        .map(|scene| {
            let names: std::collections::BTreeMap<_, _> = voltip_core::Language::ALL
                .iter()
                .map(|lang| (lang.tag(), lang.scene_name(scene.as_str()).expect("each language names every built-in scene")))
                .collect();
            json!({
                "id": scene,
                "templates": {
                    "windows": scene.template(Platform::Windows),
                    "macos": scene.template(Platform::Macos),
                    "linux": scene.template(Platform::Linux),
                    "android": scene.template(Platform::Android),
                },
                "terms": voltip_core::vocabulary::packs::terms(scene),
                // The names the history's search finds it by; the dictionaries must say the same.
                "names": names,
            })
        })
        .collect();
    check_fixture(BUILTIN_SCENES_FILE, &pretty(&rows));
}

/// docs/dictation.md §18.12: what `app_icons` answers for a computer that keeps a PNG of one
/// application and an SVG of another, is still looking for the third one's and has none of the
/// fourth.
fn app_icons() -> std::collections::BTreeMap<String, Option<String>> {
    use voltip_core::dictation::fakes::{FakeIcons, history_entry, png_icon};
    let dir = tempfile::tempdir().unwrap();
    let ids = ["code", "org.mozilla.firefox", "slack", "word"].map(String::from);
    let mut history = voltip_core::HistoryStore::open(dir.path());
    for id in &ids {
        history.push(HistoryEntry { app: Some(AppRef { id: id.clone(), name: id.clone() }), ..history_entry("一") }, 20_000).unwrap();
    }
    // Named by the SHA-256 of the id.
    let kept = dir.path().join(voltip_core::app_icons::APP_ICONS_DIR);
    std::fs::create_dir(&kept).unwrap();
    std::fs::write(kept.join("5694d08a2e53ffcae0c3103e5ad6f6076abd960eb1f8a56577040bc1028f702b.png"), png_icon([0, 120, 212, 255]).bytes).unwrap();
    std::fs::write(kept.join("7d0c67a410c57b10071996771acd949876caa4dc1acd27f26dca96e026c753f6.svg"), "<svg xmlns=\"http://www.w3.org/2000/svg\"/>").unwrap();
    let icons = voltip_core::app_icons::AppIcons::new(dir.path(), FakeIcons::new());
    let mut answer = icons.query(&voltip_core::HistoryReader::new(dir.path()), &ids).unwrap();
    // Without a core that keeps the history nothing is asked of the system.
    assert_eq!(answer.insert("slack".into(), None), None);
    answer
}

/// docs/dictation.md §4.4: the answers of the history queries, and the arguments of
/// `history_query`, in the shapes `packages/shared/src/schema.ts` parses.
#[test]
fn history_queries_fixture_matches_serde_output() {
    use voltip_core::history::{EditSource, EditedText, EntryEdits};
    use voltip_core::vocabulary::RecordingProfile;
    let entry = history_entries().remove(0);
    let bucket = |count: u32| HistoryStatsBucket {
        count,
        raw_chars: 58 * u64::from(count),
        corrected_chars: 7 * u64::from(count),
        spoken_ms: 11_000 * u64::from(count),
        latency_ms: 1231 * u64::from(count),
    };
    let answers = json!({
        "query": HistoryQuery {
            since_ms: Some(AT_MS - 3_600_000),
            starred: false,
            failed: true,
            kind: Some(TakeKind::Translate),
            query: "会议".into(),
            offset: 100,
            limit: 100,
        },
        "page": HistoryPage { entries: vec![entry.clone()], matching: 12, total: 312 },
        "entry": entry,
        "profiled": HistoryEntry { dictionary_id: Some(uuid(DICT_ID)), ..entry.clone() },
        "catalog": voltip_core::vocabulary::DictionaryCatalog {
            additional_ids: vec![uuid::Uuid::nil()],
            recording: Some(RecordingProfile { session: 42, id: uuid::Uuid::nil(), additional_ids: Vec::new() }),
            ..catalog()
        },
        // Local versions are sent only in response to explicit edit queries.
        "edits": EntryEdits {
            revision: Some(uuid(SESSION_ID)),
            saved: Some(EditedText { source: EditSource::Result, at_ms: AT_MS, text: "Meeting in A3".into() }),
            draft: Some(EditedText { source: EditSource::Processed, at_ms: AT_MS + 1, text: "Meeting in A31".into() }),
        },
        "empty_edits": EntryEdits::default(),
        // docs/dictation.md §21.7: a take the clean-up wrote in English.
        "translated": HistoryEntry {
            raw_text: "我们明天下午三点开会".into(),
            text: "Let's meet at 3 p.m. tomorrow.".into(),
            vocabulary: None,
            output_language: Some("en".into()),
            ..entry.clone()
        },
        "missing": Option::<HistoryEntry>::None,
        "app_icons": app_icons(),
        "stats": HistoryStats { buckets: vec![bucket(0), bucket(2)], total: bucket(6) },
        "hits": HistoryHits {
            dictionary: [(uuid(DICT_ID), 3)].into_iter().collect(),
            rules: [(uuid(RULE_ID), 1)].into_iter().collect(),
        },
        // docs/dictation.md §20.8: a phone's copy of a computer's history; a record the phone
        // uploaded comes back named after it.
        "mirror_entry": voltip_tauri_bridge::MirrorEntry {
            entry: HistoryEntry { origin: Some(EntryOrigin { device: "Pixel 8".into(), kind: OriginKind::Standalone }), ..entry.clone() },
            shortened: true,
        },
        "mirror_missing": Option::<voltip_tauri_bridge::MirrorEntry>::None,
        "mirror_profile": mirror_profile(),
    });
    check_fixture(HISTORY_QUERIES_FILE, &pretty(&answers));
}

/// docs/dictation.md §16.9: the drafts `vocabulary_backtest` takes (a new dictionary entry, one
/// standing in for an existing entry, a rule) and its answers, in the shapes
/// `packages/shared/src/schema.ts` parses.
#[test]
fn vocabulary_backtest_fixture_matches_serde_output() {
    use voltip_core::vocabulary::{Backtest, BacktestDraft, BacktestExample};
    let entry = DictionaryDraft { term: "Voltip".into(), heard_as: vec!["维他命".into()], enabled: true };
    let rule = RuleDraft {
        name: "非书 → 飞书".into(),
        kind: RuleKind::Literal,
        pattern: "非书".into(),
        replacement: "飞书".into(),
        case_sensitive: false,
        enabled: true,
    };
    let answers = json!({
        "dictionary_draft": BacktestDraft::Dictionary { id: None, entry: entry.clone() },
        "merge_draft": BacktestDraft::Dictionary {
            id: Some(uuid(DICT_ID)),
            entry: DictionaryDraft { heard_as: vec!["沃尔提普".into(), "维他命".into()], ..entry },
        },
        "rule_draft": BacktestDraft::Rule { id: None, rule },
        "answer": Backtest {
            scanned: 499,
            matched: 3,
            kept: 1,
            examples: vec![
                BacktestExample {
                    history_id: uuid(HISTORY_ID),
                    at_ms: AT_MS,
                    before: "维他命的安装包发给我".into(),
                    after: "Voltip的安装包发给我".into(),
                    kept: true,
                },
                BacktestExample {
                    history_id: uuid(HISTORY_ID_2),
                    at_ms: AT_MS - 86_400_000,
                    before: "…今天用维他命跑了一遍回归".into(),
                    after: "…今天用Voltip跑了一遍回归".into(),
                    kept: false,
                },
            ],
        },
        "nothing": Backtest::default(),
    });
    check_fixture(VOCABULARY_BACKTEST_FILE, &pretty(&answers));
}

/// docs/dictation.md §16.10: the learning suggestions' answers, 加入词典's outcomes, 撤销's
/// outcomes and the rules page's hints, as the shells return them.
#[test]
fn vocabulary_suggestions_fixture_matches_serde_output() {
    use voltip_core::mcp::candidates::PairExample;
    use voltip_core::vocabulary::{
        AcceptOutcome, BatchAcceptOutcome, BatchIgnoreOutcome, BatchItem, EntryClash, Refusal, RuleWarning, Suggestion, SuggestionUndo, Suggestions,
        SuggestionsAnswer, UndoOutcome,
    };
    let ready = SuggestionsAnswer::Ready(Suggestions {
        scanned: 2000,
        refined: 1480,
        skipped: 3,
        total: 41,
        repeated: 10,
        edited: 2,
        pairs: vec![
            Suggestion {
                heard: "维他命".into(),
                polished: "Voltip".into(),
                count: 12,
                last_at_ms: AT_MS,
                examples: vec![
                    PairExample { history_id: uuid(HISTORY_ID), snippet: "维他命的安装包发给我".into() },
                    PairExample { history_id: uuid(HISTORY_ID_2), snippet: "…今天用维他命跑了一遍回归".into() },
                ],
                from_edits: 0,
                from_follow: 0,
            },
            Suggestion {
                heard: "提成".into(),
                polished: "集成".into(),
                count: 3,
                last_at_ms: AT_MS - 86_400_000,
                examples: vec![PairExample { history_id: uuid(HISTORY_ID_3), snippet: "提成在 Teams 里面".into() }],
                from_edits: 0,
                from_follow: 0,
            },
            // docs/dictation.md §35: a pair the user corrected in the application, once.
            Suggestion {
                heard: "Quinn for".into(),
                polished: "Qwen 4".into(),
                count: 1,
                last_at_ms: AT_MS - 3_600_000,
                examples: vec![PairExample { history_id: uuid(HISTORY_ID_2), snippet: "我在用 Quinn for max 做测试".into() }],
                from_edits: 1,
                from_follow: 0,
            },
            // docs/dictation.md §35.10: a pair 自动跟踪输入框里的修改 read in the field, once.
            Suggestion {
                heard: "千问四".into(),
                polished: "Qwen 4".into(),
                count: 1,
                last_at_ms: AT_MS - 7_200_000,
                examples: vec![PairExample { history_id: uuid(HISTORY_ID_3), snippet: "今天测试一下千问四Max的推理能力".into() }],
                from_edits: 0,
                from_follow: 1,
            },
        ],
    });
    let undo =
        SuggestionUndo { id: uuid(HISTORY_ID_4), entry_id: uuid(DICT_ID), term: "Voltip".into(), created: false, previous_heard_as: vec!["沃提普".into()] };
    let answers = json!({
        "ready": ready,
        "history_off": SuggestionsAnswer::HistoryOff,
        "nothing": SuggestionsAnswer::Ready(Suggestions::default()),
        "accepted": AcceptOutcome::Accepted { undo },
        "refused": [
            AcceptOutcome::Refused { refusal: Refusal::Rule { rule_id: uuid(RULE_ID), name: "改回去".into(), becomes: "维他命".into() } },
            AcceptOutcome::Refused { refusal: Refusal::Entry { entry_id: uuid(DICT_ID_2), term: "Vitamin".into(), clash: EntryClash::HeardIsTerm } },
            AcceptOutcome::Refused { refusal: Refusal::Entry { entry_id: uuid(DICT_ID_2), term: "Vitamin".into(), clash: EntryClash::HeardTaken } },
            AcceptOutcome::Refused { refusal: Refusal::Entry { entry_id: uuid(DICT_ID_2), term: "Vitamin".into(), clash: EntryClash::TermTaken } },
            AcceptOutcome::Refused { refusal: Refusal::Entry { entry_id: uuid(DICT_ID), term: "Voltip".into(), clash: EntryClash::Disabled } },
            AcceptOutcome::Refused { refusal: Refusal::Entry { entry_id: uuid(DICT_ID), term: "Voltip".into(), clash: EntryClash::TooMany } },
            AcceptOutcome::Refused { refusal: Refusal::Full { max: 500 } },
            AcceptOutcome::Refused { refusal: Refusal::Failed { message: "vocabulary: dictionary.json：磁盘已满".into() } },
        ],
        "undo": [
            UndoOutcome::Undone,
            UndoOutcome::Expired,
            UndoOutcome::Gone,
            UndoOutcome::Changed,
            UndoOutcome::Failed { message: "vocabulary: dictionary.json：磁盘已满".into() },
        ],
        "batch_accepted": BatchAcceptOutcome {
            items: vec![
                BatchItem::Accepted { entry_id: uuid(DICT_ID_2), term: "飞书".into(), created: true },
                BatchItem::Accepted { entry_id: uuid(DICT_ID_2), term: "飞书".into(), created: false },
                BatchItem::Refused { refusal: Refusal::Entry { entry_id: uuid(DICT_ID), term: "Voltip".into(), clash: EntryClash::TooMany } },
            ],
            undo: Some(uuid(HISTORY_ID_4)),
        },
        "batch_refused": BatchAcceptOutcome { items: vec![BatchItem::Refused { refusal: Refusal::Full { max: 500 } }], undo: None },
        "batch_ignored": [
            BatchIgnoreOutcome::Ignored { undo: uuid(HISTORY_ID_4) },
            BatchIgnoreOutcome::Failed { message: "vocabulary: vocabulary-ignored.json：磁盘已满".into() },
        ],
        "batch_undo": [
            BatchUndoOutcome::Undone,
            BatchUndoOutcome::Expired,
            BatchUndoOutcome::Gone { term: "飞书".into() },
            BatchUndoOutcome::Changed { term: "Voltip".into() },
            BatchUndoOutcome::Failed { message: "vocabulary: dictionary.json：磁盘已满".into() },
        ],
        "rule_warnings": [
            RuleWarning::Duplicate { rule_id: uuid(RULE_ID), other_id: uuid(RULE_ID_2), other_name: "非书 → 飞书 (2)".into() },
            RuleWarning::Inverse { rule_id: uuid(RULE_ID_2), other_id: uuid(RULE_ID), other_name: "飞书 → 非书".into() },
            RuleWarning::UndoesEntry { rule_id: uuid(RULE_ID), entry_id: uuid(DICT_ID), term: "Voltip".into(), heard: "维他命".into() },
        ],
    });
    check_fixture(VOCABULARY_SUGGESTIONS_FILE, &pretty(&answers));
}

/// docs/dictation.md §25: the setup commands the core copies, for every tool and both shells'
/// syntax, with a stand-in token; the settings build the same text around a placeholder.
#[test]
fn mcp_setup_fixture_matches_the_core() {
    use voltip_core::mcp::{SetupClient, setup_command};
    let address = "http://127.0.0.1:47841/mcp";
    let token = "TOKEN";
    let rows: Vec<Value> = [SetupClient::ClaudeCode, SetupClient::Codex]
        .into_iter()
        .flat_map(|client| {
            [false, true].map(|windows| json!({ "client": client, "windows": windows, "address": address, "token": token, "command": setup_command(client, address, token, windows) }))
        })
        .collect();
    check_fixture(MCP_SETUP_FILE, &pretty(&rows));
}

/// docs/dictation.md §25: the correction summary's diff in Rust is the history page's in
/// TypeScript (`refine.ts`); `diff-parity.test.ts` runs `diffSegments` on the same cases.
#[test]
fn diff_fixture_matches_the_core() {
    use voltip_core::mcp::candidates::{diff_segments, replacements};
    let cases = [
        ("今天用维他命测了一下", "今天用 Voltip 测了一下。"),
        ("发到非书群，然后提成在teams里面", "发到飞书群。然后集成在 Teams 里面。"),
        ("把 fetch user 改成 async 然后加上错误处理", "把 fetchUser 改成 async，然后加上错误处理。"),
        ("嗯 那个 我们 v1.2-rc 的 PR 3 合了吗", "我们 v1.2-rc 的 PR #3 合了吗？"),
        ("a  b\u{3000}c  d", "a b c d"),
        ("", "全新的一句"),
        ("全部删掉", ""),
        ("Voltip", "Voltip"),
    ];
    let rows: Vec<Value> = cases
        .iter()
        .map(|(raw, text)| {
            let pairs: Vec<Value> =
                replacements(raw, text).unwrap().into_iter().map(|r| json!({ "heard": r.heard, "polished": r.polished, "at": r.at })).collect();
            json!({ "raw": raw, "text": text, "segments": diff_segments(raw, text).unwrap(), "pairs": pairs })
        })
        .collect();
    check_fixture(DIFF_FILE, &pretty(&rows));
}

/// docs/dictation.md §4.6: the answers of `backup_export`, `backup_open` and `backup_import` with
/// every outcome and every code, and the parts a page sends, in the shapes
/// `packages/shared/src/schema.ts` parses.
#[test]
fn backup_fixture_matches_serde_output() {
    use voltip_core::backup::{
        BACKUP_FORMAT, BACKUP_VERSION, BackupCounts, BackupError, BackupManifest, BackupPart, BackupParts, ExportOutcome, ImportFailure, ImportOutcome,
        ImportReport, OpenOutcome, PartFailure, PartReport, Skipped,
    };
    const BACKUP_FILE: &str = "backup.json";
    let counts = BackupCounts { history: 20_000, dictionary: 12, rules: 3, scenes: 9, presets: 2 };
    let manifest = BackupManifest {
        format: BACKUP_FORMAT.into(),
        version: BACKUP_VERSION,
        app_version: "0.1.4".into(),
        created_at_ms: AT_MS,
        device: "Studio".into(),
        platform: Platform::Windows,
        counts,
    };
    let part = |part: BackupPart, in_file: u32, restored: u32, skipped: Skipped| PartReport { part, in_file, restored, skipped, removed: 0, error: None };
    let report = ImportReport {
        snapshot: None,
        mode: ImportMode::Merge,
        parts: vec![
            part(BackupPart::Presets, 2, 1, Skipped { duplicate: 1, ..Skipped::default() }),
            part(BackupPart::Scenes, 9, 2, Skipped { duplicate: 7, ..Skipped::default() }),
            part(BackupPart::Dictionary, 12, 9, Skipped { duplicate: 1, conflict: 1, invalid: 1, ..Skipped::default() }),
            part(BackupPart::Rules, 3, 0, Skipped::default()).failed(PartFailure::Write),
            PartReport { removed: 5, ..part(BackupPart::History, 20_000, 19_000, Skipped { duplicate: 10, older: 990, ..Skipped::default() }) },
        ],
    };
    let unavailable = PartReport::new(BackupPart::History, 3).failed(PartFailure::Unavailable);
    let answers = json!({
        "parts": BackupParts { history: true, dictionary: true, rules: false, scenes: true, presets: false },
        "export": [
            ExportOutcome::Saved { path: "C:\\Users\\me\\Documents\\Voltip 备份 2026-10-13.voltip-backup".into(), counts, bytes: 10_951_433 },
            ExportOutcome::Cancelled,
            ExportOutcome::failed(&BackupError::Write("No space left on device (os error 28)".into())),
            ExportOutcome::failed(&BackupError::History("database is locked".into())),
            ExportOutcome::unsupported(),
        ],
        "open": [
            OpenOutcome::Preview { token: uuid(HISTORY_ID), manifest },
            OpenOutcome::Cancelled,
            OpenOutcome::failed(&BackupError::Unreadable("Permission denied (os error 13)".into())),
            OpenOutcome::failed(&BackupError::NotBackup),
            OpenOutcome::failed(&BackupError::Damaged("EOF while parsing a list at line 8 column 0".into())),
            OpenOutcome::failed(&BackupError::TooNew(2)),
            OpenOutcome::failed(&BackupError::TooLarge),
            OpenOutcome::unsupported(),
        ],
        "import": [
            ImportOutcome::Done { report },
            // docs/dictation.md §4.6.1: a replacing import names the automatic backup it made first.
            ImportOutcome::Done {
                report: ImportReport {
                    mode: ImportMode::Replace,
                    parts: vec![unavailable],
                    snapshot: Some(format!(
                        "C:\\Users\\me\\AppData\\Roaming\\voltip\\Voltip\\data\\backups\\voltip-auto-20261030-152000-import-{}.voltip-backup",
                        voltip_core::backup::auto::device_tag(&DESKTOP_KEY)
                    )),
                },
            },
            ImportOutcome::failed(ImportFailure::Expired),
            ImportOutcome::failed(ImportFailure::Unavailable),
            ImportOutcome::failed(ImportFailure::Unsupported),
            ImportOutcome::failed(ImportFailure::Busy),
            ImportOutcome::Failed { code: ImportFailure::SnapshotFailed, detail: "No space left on device (os error 28)".into() },
        ],
    });
    check_fixture(BACKUP_FILE, &pretty(&answers));
}

/// Regression (public release, 2026-09-27): the build's own service and relay never reach the
/// UI. The samples compile a built-in service in; no fixture may name its hosts or keys.
#[test]
fn regression_no_fixture_names_the_builtin_host() {
    let texts = [pretty(&full_state()), pretty(&all_events()), pretty(&all_commands())];
    for text in &texts {
        for needle in ["builtin-host", "builtin-token", "builtin-key"] {
            assert!(!text.contains(needle), "{needle} reached the wire:\n{text}");
        }
    }
    let builtin_relay: Value =
        serde_json::to_value(RelayStatus { endpoint: None, source: RelaySource::Builtin, state: ConnectionState::Connected, attempts: 0, last_failure: None })
            .unwrap();
    assert!(builtin_relay.get("endpoint").is_none());
}
