//! Offline speech recognition for the dictation pipeline (docs/dictation.md §10, §11).
//!
//! * [`catalogue`] — the static table of downloadable models (id, engine, tier, capabilities, HF
//!   repo, file sizes and sha256), shipped with the binary: two Qwen3-ASR GGUF tiers, two int8
//!   ONNX offline models, one streaming Zipformer, MedASR (GGUF) and the Silero VAD.
//! * [`store`] — [`ModelStore`]: the on-disk library under `<app data dir>/models`: scan, resumable
//!   download with sha256 verification and `manifest.json`, removal. Implements
//!   [`voltip_core::ModelManager`] so the core can drive it.
//! * [`relocate`] — moving that library to a folder the user chose ([`ModelStore::move_to`],
//!   docs/dictation.md §10.9); [`ModelsRoot`] is the folder every part of the library shares.
//! * [`transcriber`] — [`LocalTranscriber`]: [`voltip_core::dictation::Transcriber`] over a local
//!   recogniser, loaded once and kept, inference on a blocking thread. The engines sit behind
//!   [`transcriber::RecognizerLoader`]: transcribe.cpp for the GGUF tiers (`gguf.rs`), sherpa-onnx
//!   for SenseVoice / Paraformer (`sherpa.rs`); the unit tests run on a fake without a model file,
//!   the real inference tests need `VOLTIP_LOCAL_MODEL_DIR` / `VOLTIP_LOCAL_GGUF`.
//! * [`pool`] — the recognisers in memory, the GPU's record and how long a take waits for a busy
//!   one (docs/dictation.md §29).
//! * [`streaming`] — [`LocalStreamingTranscriber`]: [`voltip_core::dictation::StreamingTranscriber`]
//!   over the streaming Zipformer (sherpa-onnx `OnlineRecognizer`) for the live preview.
//! * [`vad`] — [`VadTrimmer`]: the Silero VAD (sherpa-onnx `VoiceActivityDetector`, catalogue
//!   entry `silero-vad`, an auxiliary entry the UI never shows) that cuts a take to its speech
//!   before a local whole-take transcription when `vad_trim` is on (docs/dictation.md §12).
//!
//! Nothing here knows a production hostname: the optional first-choice mirror comes from the
//! build-time `VOLTIP_MODEL_BASE_URL`; the public sources are huggingface.co and hf-mirror.com, and
//! for the streaming model the sherpa-onnx release on GitHub (docs/dictation.md §29.12).
//! Desktop only: the mobile shell does not depend on this crate.

#![forbid(unsafe_code)]
#![warn(missing_docs)]
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used))]

pub mod catalogue;
pub mod cli;
pub mod compute;
mod gguf;
mod logged;
pub mod pool;
pub mod relocate;
pub mod root;
pub mod segmenter;
mod sherpa;
pub mod store;
pub mod streaming;
pub mod transcriber;
pub mod vad;

pub use catalogue::{
    CATALOGUE, Capability, DEFAULT_MODEL_ID, Engine, ModelEntry, ModelFile, Package, STREAMING_MODEL_ID, Tier, VAD_MODEL_ID, entry, streaming_entry, vad_entry,
};
pub use compute::{Compute, GpuInfo, HardwareInfo, LocalDevice, hardware};
pub use pool::{GPU_STRIKE_WINDOW, LOCK_WAIT};
pub use relocate::STAGING_SUFFIX;
pub use root::ModelsRoot;
pub use segmenter::{VadSegmenter, VadSegmenterFactory};
pub use sherpa::TAIL_PADDING_SAMPLES;
pub use store::{
    CATALOGUE_VERSION, DISK_HEADROOM, FreeSpace, ImportError, MANIFEST_FILE, Manifest, ModelStore, RELEASE_BASE_URL, SlowSourcePolicy, Source, StoreError,
    bytes_to_fetch, release_base,
};
pub use streaming::{LocalStreamingTranscriber, StreamingLoader, StreamingRecognizer};
pub use transcriber::{Abort, BUSY, DefaultLoader, LocalFailure, LocalTranscriber, MIN_INPUT, RecognizeError, Recognizer, RecognizerLoader, decode_wav};
pub use vad::{SpeechSpan, Trim, VadLoader, VadTrimmer, VoiceActivity};
