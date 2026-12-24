//! The on-disk model library (docs/dictation.md §10): `<models_root>/<id>/` holds the model files,
//! a `manifest.json` once everything is verified, and `<file>.part` while a download is in flight.
//!
//! Download: sources are tried in order (`VOLTIP_MODEL_BASE_URL` mirror when the build has one,
//! huggingface.co, hf-mirror.com; for a model published as a release package, the mirror and then
//! the package, docs/dictation.md §29.12; a model under terms, MedASR, never from the mirror,
//! §10.10); each file streams into `<file>.part` with a `Range`
//! header when a partial file exists, then its sha256 is checked and only then is it flushed to the
//! disk and renamed into place (the manifest the same way), so a crash never leaves a final name
//! over blocks that did not reach the disk. A wrong hash is a failure that keeps the `.part` for the retry
//! (which re-checks it and starts over when it is still wrong). Cancellation stops between chunks
//! and keeps the `.part` too. Before the first byte, the bytes still missing plus
//! [`DISK_HEADROOM`] must fit in the free space of the library's file system.
//!
//! Auxiliary entries (docs/dictation.md §12: the Silero VAD, `Tier::Auxiliary`) are never listed
//! by [`ModelStore::scan`] — the UI has no card for them — and are installed as a dependency: after
//! every recognition model while the [`ModelStore::with_auxiliary`] flag (`vad_trim`) is on, or on
//! demand through [`ModelStore::spawn_auxiliary_download`] when the flag turns on later. Their
//! failure never fails the model they came with (the feature is fail-open).

use std::collections::BTreeMap;
use std::io::{Read, Seek as _, SeekFrom, Write as _};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use sha2::{Digest as _, Sha256};
use tokio::io::AsyncWriteExt as _;
use voltip_core::{
    CancelToken, ModelDownloadError, ModelFileView, ModelImportError, ModelInstallState, ModelManager, ModelPackageView, ModelState, PackageProblem,
    ProgressSink, RelocateCommit, RelocateProgress, Relocated,
};

use crate::catalogue::{CATALOGUE, ModelEntry, ModelFile, Package};
use crate::logged::last_name;
use crate::root::ModelsRoot;

/// Name of the per-model manifest.
pub const MANIFEST_FILE: &str = "manifest.json";
/// Bumped when the on-disk layout or the catalogue's file set changes incompatibly.
pub const CATALOGUE_VERSION: u32 = 1;
/// Build-time first-choice mirror (`<base>/<repo>/<file>`); absent from source and docs.
pub const MODEL_BASE_URL_ENV: &str = "VOLTIP_MODEL_BASE_URL";
/// Build-time host for the model packages (`<base>/<package path>`, docs/dictation.md §29.12) in
/// place of GitHub: a mirror of its releases, or a test server.
pub const MODEL_RELEASE_BASE_URL_ENV: &str = "VOLTIP_MODEL_RELEASE_BASE_URL";
/// Where the model packages are published when the build names no other host.
pub const RELEASE_BASE_URL: &str = "https://github.com";
/// TCP connect deadline per attempt.
pub const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
/// A source that sends nothing for this long is abandoned for the next one.
pub const READ_TIMEOUT: Duration = Duration::from_secs(60);

/// When a source is too slow to wait for: measured over each rolling `window`, a rate below
/// `min_bytes_per_sec` moves the download to the next source, which resumes the `.part` with a
/// `Range` request. The last source is never abandoned for being slow — only a stall
/// ([`READ_TIMEOUT`]) or an error ends it. Measured 2026-09-26 from one host: the build mirror
/// delivered 29 KB/s while huggingface.co delivered 3.9 MB/s; without this the 239 MB SenseVoice
/// model would have taken over two hours on the first source.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SlowSourcePolicy {
    /// Length of one measurement window.
    pub window: Duration,
    /// Minimum average rate over a window before another source is tried.
    pub min_bytes_per_sec: u64,
}

impl Default for SlowSourcePolicy {
    /// 15 s windows, 256 KiB/s (a 239 MB model in about 16 minutes at the floor).
    fn default() -> Self {
        Self { window: Duration::from_secs(15), min_bytes_per_sec: 256 * 1024 }
    }
}

/// Free space a download leaves on the disk: a model never fills the file system to the last byte.
pub const DISK_HEADROOM: u64 = 100_000_000;

/// [`ModelStore`]'s background work: nothing.
pub(crate) const IDLE: u8 = 0;
/// [`ModelStore`]'s background work: fetching the auxiliary models.
pub(crate) const FETCHING: u8 = 1;
/// [`ModelStore`]'s background work: moving the library (docs/dictation.md §10.9).
pub(crate) const MOVING: u8 = 2;

/// Reads the free bytes under a path.
type FreeSpaceProbe = dyn Fn(&Path) -> std::io::Result<u64> + Send + Sync;

/// Free bytes on the file system that holds a path (tests pin the answer).
#[derive(Clone)]
pub struct FreeSpace(Arc<FreeSpaceProbe>);

impl FreeSpace {
    /// What the operating system says (`statvfs` / `GetDiskFreeSpaceExW`), for this user.
    pub fn system() -> Self {
        Self::from_fn(|path| fs4::available_space(path))
    }

    /// Always `bytes`.
    pub fn fixed(bytes: u64) -> Self {
        Self::from_fn(move |_| Ok(bytes))
    }

    /// Any probe.
    pub fn from_fn(probe: impl Fn(&Path) -> std::io::Result<u64> + Send + Sync + 'static) -> Self {
        Self(Arc::new(probe))
    }

    /// Free bytes under `path`.
    pub fn at(&self, path: &Path) -> std::io::Result<u64> {
        (self.0)(path)
    }
}

impl std::fmt::Debug for FreeSpace {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("FreeSpace")
    }
}

/// Written after every file of a model verified; its presence is what makes a model "installed".
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Manifest {
    /// Catalogue id.
    pub id: String,
    /// [`CATALOGUE_VERSION`] at download time.
    pub version: u32,
    /// Unix time in seconds when the last file verified.
    pub downloaded_at: u64,
    /// File name → verified sha256.
    pub files: BTreeMap<String, String>,
}

/// Where a model's files may be fetched from.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Source {
    /// `<base>/<repo>/<file>` (a plain mirror of the repo trees): every model, file by file, except
    /// one under terms ([`ModelEntry::terms`], docs/dictation.md §10.10), which comes only from its
    /// public sources.
    Base(String),
    /// `<base>/<repo>/resolve/main/<file>` (Hugging Face and its mirrors): the models published
    /// there, file by file.
    HfResolve(String),
    /// `<base>/<package path>` (GitHub releases): the models published as one package
    /// ([`ModelEntry::package`], docs/dictation.md §29.12).
    Release(String),
}

impl Source {
    /// The URL of `file` of `entry` at this source, when it serves the model file by file.
    pub fn file_url(&self, entry: &ModelEntry, file: &str) -> Option<String> {
        match self {
            Self::Base(base) if entry.terms.is_none() => Some(format!("{}/{}/{file}", base.trim_end_matches('/'), entry.repo)),
            Self::HfResolve(base) if entry.package.is_none() => Some(format!("{}/{}/resolve/main/{file}", base.trim_end_matches('/'), entry.repo)),
            Self::Base(_) | Self::HfResolve(_) | Self::Release(_) => None,
        }
    }

    /// The URL of `entry`'s package at this source, when it serves one.
    pub fn package_url(&self, entry: &ModelEntry) -> Option<String> {
        match (self, entry.package) {
            (Self::Release(base), Some(package)) => Some(format!("{}/{}", base.trim_end_matches('/'), package.path)),
            _ => None,
        }
    }

    /// The documented order: the build's mirror (if any), huggingface.co, hf-mirror.com, the
    /// GitHub releases.
    pub fn defaults() -> Vec<Self> {
        let mut sources = Vec::with_capacity(4);
        if let Some(base) = option_env!("VOLTIP_MODEL_BASE_URL").map(str::trim).filter(|b| !b.is_empty()) {
            sources.push(Self::Base(base.to_owned()));
        }
        sources.push(Self::HfResolve("https://huggingface.co".into()));
        sources.push(Self::HfResolve("https://hf-mirror.com".into()));
        sources.push(Self::Release(release_base().to_owned()));
        sources
    }
}

/// The host of the model packages: the build's `VOLTIP_MODEL_RELEASE_BASE_URL`, else GitHub.
pub fn release_base() -> &'static str {
    option_env!("VOLTIP_MODEL_RELEASE_BASE_URL").map(str::trim).filter(|b| !b.is_empty()).unwrap_or(RELEASE_BASE_URL)
}

/// Why [`ModelStore::import`] did not install a model.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ImportError {
    /// Catalogue files absent from the directory (or not of their size), and files there whose
    /// sha256 is not the catalogue's.
    Incomplete {
        /// Absent, or not of the catalogue size.
        missing: Vec<String>,
        /// The right size, the wrong content.
        mismatched: Vec<String>,
    },
    /// The library failed (unknown id, file system trouble).
    Store(StoreError),
}

/// Why a library operation failed.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum StoreError {
    /// The id is not in the catalogue.
    #[error("目录中没有 {0}")]
    UnknownModel(String),
    /// The cancel token fired.
    #[error("已取消")]
    Cancelled,
    /// File system trouble.
    #[error("io: {0}")]
    Io(String),
    /// Every source failed; carries the last reason.
    #[error("下载失败：{0}")]
    Download(String),
    /// A source delivered less than the [`SlowSourcePolicy`] floor; the next source takes over.
    /// Never the final result of a download: sources dropped for this get a patient second pass.
    #[error("下载源太慢：{kib_per_sec} KB/s")]
    TooSlow {
        /// Measured rate over the last window.
        kib_per_sec: u64,
    },
    /// The package a model comes in cannot be used (docs/dictation.md §29.12): it does not unpack,
    /// or a file of the model is missing from it or not the catalogue's. A downloaded package is
    /// deleted; the next download fetches it again.
    #[error("模型包无法使用：{}", package_problem(.0))]
    Package(PackageProblem),
    /// The downloaded file's sha256 is not the catalogue's.
    #[error("sha256 mismatch: {file}")]
    Checksum {
        /// Which file.
        file: String,
    },
    /// The bytes still missing plus [`DISK_HEADROOM`] do not fit on the disk; nothing was fetched.
    #[error("磁盘空间不足：此模型还需 {} MB 空闲空间，当前可用 {} MB", megabytes_up(.needed), megabytes(.available))]
    NoSpace {
        /// Bytes still to download plus the headroom.
        needed: u64,
        /// Free bytes on the library's file system.
        available: u64,
    },
    /// The models a move copies, plus [`DISK_HEADROOM`], do not fit where they go; nothing moved
    /// (docs/dictation.md §10.9).
    #[error("所选位置空间不足：移动模型需要 {} MB 空闲空间，当前可用 {} MB", megabytes_up(.needed), megabytes(.available))]
    MoveNoSpace {
        /// Bytes to copy plus the headroom.
        needed: u64,
        /// Free bytes where the library goes.
        available: u64,
    },
    /// The library cannot go to the chosen folder, or a move failed and was undone; the reason
    /// is in words.
    #[error("{0}")]
    Move(String),
    /// The library is busy with something that cannot run alongside (a download and a move).
    #[error("{0}")]
    Busy(&'static str),
}

/// A [`PackageProblem`] in words (the log and the command line; the card has its own words).
fn package_problem(problem: &PackageProblem) -> String {
    match problem {
        PackageProblem::Broken => "压缩包损坏或不完整".to_owned(),
        PackageProblem::Missing { files } => format!("包里没有 {}", files.join("、")),
        PackageProblem::Mismatched { files } => format!("包里的 {} 不是这个模型的文件", files.join("、")),
    }
}

/// Whole decimal megabytes, rounded down (what is free).
fn megabytes(bytes: &u64) -> u64 {
    bytes / 1_000_000
}

/// Whole decimal megabytes, rounded up (what is needed).
fn megabytes_up(bytes: &u64) -> u64 {
    bytes.div_ceil(1_000_000)
}

impl From<StoreError> for String {
    fn from(value: StoreError) -> Self {
        value.to_string()
    }
}

impl From<StoreError> for ModelDownloadError {
    fn from(value: StoreError) -> Self {
        let package = match &value {
            StoreError::Package(problem) => Some(problem.clone()),
            _ => None,
        };
        Self { message: value.to_string(), package }
    }
}

impl From<std::io::Error> for StoreError {
    fn from(value: std::io::Error) -> Self {
        Self::Io(value.to_string())
    }
}

/// The model library rooted at one directory.
#[derive(Clone, Debug)]
pub struct ModelStore {
    pub(crate) root: ModelsRoot,
    pub(crate) catalogue: &'static [ModelEntry],
    sources: Vec<Source>,
    /// Install the auxiliary entries along with every recognition model (docs/dictation.md §12
    /// `vad_trim`); shared with whoever tracks the setting.
    auxiliary: Arc<AtomicBool>,
    /// What runs on the library in the background ([`IDLE`], [`FETCHING`] the auxiliary models,
    /// [`MOVING`] it to another folder): one of them at a time.
    pub(crate) busy: Arc<AtomicU8>,
    /// When to give up on a slow source for the next one.
    slow: SlowSourcePolicy,
    /// Where the free-space check before a download reads the disk.
    pub(crate) free_space: FreeSpace,
    /// The proxy plan downloads follow (docs/dictation.md §24).
    network: voltip_net::NetworkRef,
    /// A move renames folders when it can (tests turn it off to copy on one file system).
    pub(crate) renames: bool,
}

impl ModelStore {
    /// The real catalogue and the documented sources under `root` (`<app data dir>/models`).
    pub fn new(root: impl Into<ModelsRoot>) -> Self {
        Self::with_sources(root, CATALOGUE, Source::defaults())
    }

    /// Any catalogue and sources (tests point at a local server with tiny files).
    pub fn with_sources(root: impl Into<ModelsRoot>, catalogue: &'static [ModelEntry], sources: Vec<Source>) -> Self {
        Self {
            root: root.into(),
            catalogue,
            sources,
            auxiliary: Arc::new(AtomicBool::new(false)),
            busy: Arc::new(AtomicU8::new(IDLE)),
            slow: SlowSourcePolicy::default(),
            free_space: FreeSpace::system(),
            network: voltip_net::NetworkRef::default(),
            renames: true,
        }
    }

    /// Moves copy every folder, as between two disks (tests: their folders share one file system).
    #[doc(hidden)]
    pub fn copying_moves(self) -> Self {
        Self { renames: false, ..self }
    }

    /// Download through `network`'s proxy plan.
    pub fn with_network(self, network: &Arc<voltip_net::Network>) -> Self {
        Self { network: voltip_net::NetworkRef::new(network), ..self }
    }

    /// Replace the [`SlowSourcePolicy`] (tests use millisecond windows).
    pub fn with_slow_source_policy(self, slow: SlowSourcePolicy) -> Self {
        Self { slow, ..self }
    }

    /// Replace the free-space probe (tests pin a small disk).
    pub fn with_free_space(self, free_space: FreeSpace) -> Self {
        Self { free_space, ..self }
    }

    /// Share the flag that says whether the auxiliary entries (the VAD) are wanted: while it is
    /// `true`, every recognition model download also installs them.
    pub fn with_auxiliary(self, flag: Arc<AtomicBool>) -> Self {
        Self { auxiliary: flag, ..self }
    }

    /// Whether auxiliary entries are installed along with the recognition models right now.
    pub fn auxiliary_wanted(&self) -> bool {
        self.auxiliary.load(Ordering::SeqCst)
    }

    /// Flip the shared flag (the engine factory calls this with `EngineSettings.vad_trim`).
    pub fn set_auxiliary_wanted(&self, wanted: bool) {
        self.auxiliary.store(wanted, Ordering::SeqCst);
    }

    /// The library directory.
    pub fn root(&self) -> PathBuf {
        self.root.get()
    }

    /// The shared root itself, for the recognisers and the VAD that read the same library.
    pub fn shared_root(&self) -> ModelsRoot {
        self.root.clone()
    }

    /// The catalogue this store serves.
    pub fn catalogue(&self) -> &'static [ModelEntry] {
        self.catalogue
    }

    /// The sources in the order they are tried.
    pub fn sources(&self) -> &[Source] {
        &self.sources
    }

    /// Directory of one model.
    pub fn dir(&self, id: &str) -> PathBuf {
        self.root.join(id)
    }

    fn entry(&self, id: &str) -> Result<&'static ModelEntry, StoreError> {
        self.catalogue.iter().find(|e| e.id == id).ok_or_else(|| StoreError::UnknownModel(id.to_owned()))
    }

    /// Every catalogue entry the UI shows as a card, with its install state (`active` left
    /// `false`). Auxiliary entries are left out: they are dependencies, not choices.
    pub fn scan(&self) -> Vec<ModelState> {
        self.catalogue.iter().filter(|e| e.tier.is_visible()).map(|e| self.view(e)).collect()
    }

    /// Every catalogue entry, auxiliary ones included, with its install state.
    pub fn scan_all(&self) -> Vec<ModelState> {
        self.catalogue.iter().map(|e| self.view(e)).collect()
    }

    /// One entry as the UI sees it: its install state, its directory, and its files with the
    /// public addresses a manual download can use (docs/dictation.md §10).
    fn view(&self, entry: &ModelEntry) -> ModelState {
        let dir = self.dir(entry.id);
        let mut state = entry.state(installed_state(&dir, entry));
        state.dir = dir.to_string_lossy().into_owned();
        state.files =
            entry.files().iter().map(|f| ModelFileView { name: f.name.to_owned(), size_bytes: f.size, urls: self.public_urls(entry, f.name) }).collect();
        // The package's official address: a build's own release host is never shown either.
        state.package = entry.package.map(|p| ModelPackageView { name: p.file_name().to_owned(), urls: vec![format!("{RELEASE_BASE_URL}/{}", p.path)] });
        state
    }

    /// Where `file` of `entry` can be downloaded by hand: the Hugging Face sources in their order.
    /// A build's own mirror (`Source::Base`) is a host the interface never shows.
    pub fn public_urls(&self, entry: &ModelEntry, file: &str) -> Vec<String> {
        self.sources.iter().filter(|s| matches!(s, Source::HfResolve(_))).filter_map(|s| s.file_url(entry, file)).collect()
    }

    /// The auxiliary entries that are not installed yet.
    fn missing_auxiliary(&self) -> Vec<&'static ModelEntry> {
        self.catalogue.iter().filter(|e| !e.tier.is_visible() && !is_installed(&self.dir(e.id), e)).collect()
    }

    /// Install every missing auxiliary entry now. Errors are returned but never stop the caller
    /// from using the recognition models: trimming is fail-open.
    pub async fn install_auxiliary(&self, progress: ProgressSink, cancel: CancelToken) -> Result<usize, StoreError> {
        let mut installed = 0;
        for entry in self.missing_auxiliary() {
            self.install(entry, &progress, &cancel).await?;
            installed += 1;
        }
        Ok(installed)
    }

    /// Install the missing auxiliary entries on a background task when the flag is on and nothing
    /// is missing or running already; returns whether a download was started. Called from inside a
    /// Tokio runtime (the core task) whenever the setting changes.
    pub fn spawn_auxiliary_download(&self) -> bool {
        self.auxiliary_wanted() && self.spawn_auxiliary_fetch()
    }

    /// [`ModelStore::spawn_auxiliary_download`] whatever the flag says: a long take cuts at the
    /// pauses the VAD finds whether trimming is on or not (docs/dictation.md §22).
    pub fn spawn_auxiliary_fetch(&self) -> bool {
        if self.missing_auxiliary().is_empty() {
            return false;
        }
        let Ok(runtime) = tokio::runtime::Handle::try_current() else {
            tracing::debug!("no Tokio runtime here; the auxiliary models wait for the next model download");
            return false;
        };
        // Not twice, and not into a library that is moving (it is fetched after the move).
        if self.busy.compare_exchange(IDLE, FETCHING, Ordering::SeqCst, Ordering::SeqCst).is_err() {
            return false;
        }
        let store = self.clone();
        runtime.spawn(async move {
            match store.install_auxiliary(Arc::new(|_| {}), CancelToken::new()).await {
                Ok(n) => tracing::info!(installed = n, "auxiliary models installed"),
                Err(e) => tracing::warn!(error = %e, "auxiliary model download failed; what needs it stays off until the next try"),
            }
            store.busy.store(IDLE, Ordering::SeqCst);
        });
        true
    }

    /// Refuse to write into a library that is moving (docs/dictation.md §10.9): the core never
    /// asks for it, and a model fetched meanwhile would land in the folder being left.
    fn refuse_while_moving(&self) -> Result<(), StoreError> {
        if self.busy.load(Ordering::SeqCst) == MOVING { Err(StoreError::Busy("正在移动模型，请稍后再试")) } else { Ok(()) }
    }

    /// Install state of one entry.
    pub fn install_state(&self, id: &str) -> Result<ModelInstallState, StoreError> {
        let entry = self.entry(id)?;
        Ok(installed_state(&self.dir(id), entry))
    }

    /// Fetch and verify every file of `id`; see the module documentation for the resume and
    /// verification rules. `progress` receives `Downloading` (throttling is the caller's business),
    /// `Verifying`, and nothing after the returned `Installed`.
    pub async fn download(&self, id: &str, progress: ProgressSink, cancel: CancelToken) -> Result<ModelInstallState, StoreError> {
        let entry = self.entry(id)?;
        self.refuse_while_moving()?;
        let state = self.install(entry, &progress, &cancel).await?;
        // A recognition model brings its dependencies along when they are wanted (§12); their
        // failure is logged, never propagated — the model itself is installed and usable.
        if entry.engine.is_offline() && self.auxiliary_wanted() {
            for aux in self.missing_auxiliary() {
                if let Err(e) = self.install(aux, &progress, &cancel).await {
                    tracing::warn!(model = aux.id, error = %e, "auxiliary model did not install; the feature that needs it stays off");
                }
            }
        }
        Ok(state)
    }

    /// Install `id` from files a person put into its directory: every catalogue file must be
    /// there with its size and sha256; then the manifest is written, as a download writes it.
    /// What is missing or not the catalogue's file comes back by name.
    pub async fn import(&self, id: &str, progress: ProgressSink) -> Result<ModelInstallState, ImportError> {
        let entry = self.entry(id).map_err(ImportError::Store)?;
        self.refuse_while_moving().map_err(ImportError::Store)?;
        let dir = self.dir(id);
        progress(ModelInstallState::Verifying);
        // The package a model comes in, put into its folder (docs/dictation.md §29.12), is unpacked
        // first. It is the person's file: one that cannot be used stays for them to replace.
        if let Some(package) = entry.package {
            let archive = dir.join(package.file_name());
            if tokio::fs::metadata(&archive).await.is_ok_and(|m| m.is_file()) {
                let wanted: Vec<&'static ModelFile> =
                    entry.files().iter().filter(|f| !std::fs::metadata(dir.join(f.name)).is_ok_and(|m| m.len() == f.size)).collect();
                let (from, into) = (archive.clone(), dir.clone());
                tokio::task::spawn_blocking(move || unpack(&from, package.dir, &wanted, &into, &CancelToken::new()))
                    .await
                    .map_err(|e| ImportError::Store(StoreError::Io(e.to_string())))?
                    .map_err(ImportError::Store)?;
                tracing::info!(model = id, "model files unpacked from the package put into its folder");
                remove_if_present(&archive).await;
            }
        }
        let check_dir = dir.clone();
        let (missing, mismatched) = tokio::task::spawn_blocking(move || -> Result<(Vec<String>, Vec<String>), StoreError> {
            let (mut missing, mut mismatched) = (Vec::new(), Vec::new());
            for file in entry.files() {
                let path = check_dir.join(file.name);
                if !std::fs::metadata(&path).is_ok_and(|m| m.is_file() && m.len() == file.size) {
                    missing.push(file.name.to_owned());
                } else if sha256_file(&path)? != file.sha256 {
                    mismatched.push(file.name.to_owned());
                }
            }
            Ok((missing, mismatched))
        })
        .await
        .map_err(|e| ImportError::Store(StoreError::Io(e.to_string())))?
        .map_err(ImportError::Store)?;
        if !missing.is_empty() || !mismatched.is_empty() {
            tracing::info!(model = id, ?missing, ?mismatched, "manual import incomplete");
            return Err(ImportError::Incomplete { missing, mismatched });
        }
        let manifest = Manifest {
            id: entry.id.to_owned(),
            version: CATALOGUE_VERSION,
            downloaded_at: now_secs(),
            files: entry.files().iter().map(|f| (f.name.to_owned(), f.sha256.to_owned())).collect(),
        };
        write_manifest(&dir, &manifest).await.map_err(ImportError::Store)?;
        tracing::info!(model = id, "model imported by hand");
        // As after a download: the dependencies come along when they are wanted, best effort.
        if entry.engine.is_offline() {
            self.spawn_auxiliary_download();
        }
        Ok(ModelInstallState::Installed { path: dir.to_string_lossy().into_owned(), installed_at: manifest.downloaded_at })
    }

    /// Fetch and verify every file of `entry` and write its manifest.
    async fn install(&self, entry: &'static ModelEntry, progress: &ProgressSink, cancel: &CancelToken) -> Result<ModelInstallState, StoreError> {
        let dir = self.dir(entry.id);
        // Its files were verified before the manifest was written (by a download or an import):
        // downloading an installed model again fetches and hashes nothing.
        if let installed @ ModelInstallState::Installed { .. } = installed_state(&dir, entry) {
            return Ok(installed);
        }
        tokio::fs::create_dir_all(&dir).await?;
        self.check_space(entry, &dir)?;
        let client = self
            .network
            .apply(reqwest::Client::builder())
            .connect_timeout(CONNECT_TIMEOUT)
            .read_timeout(READ_TIMEOUT)
            .user_agent(concat!("voltip/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|e| StoreError::Download(e.to_string()))?;
        let mut manifest = Manifest { id: entry.id.to_owned(), version: CATALOGUE_VERSION, downloaded_at: 0, files: BTreeMap::new() };
        for file in entry.files() {
            self.fetch_file(&client, entry, file, &dir, progress, cancel).await?;
            manifest.files.insert(file.name.to_owned(), file.sha256.to_owned());
        }
        if let Some(package) = entry.package {
            // Every file is in place: a package a cancel left whole, or part of one, is not needed.
            remove_if_present(&dir.join(package.file_name())).await;
            remove_if_present(&dir.join(format!("{}.part", package.file_name()))).await;
        }
        manifest.downloaded_at = now_secs();
        write_manifest(&dir, &manifest).await?;
        tracing::info!(model = entry.id, "model installed");
        Ok(ModelInstallState::Installed { path: dir.to_string_lossy().into_owned(), installed_at: manifest.downloaded_at })
    }

    /// Refuse the download before its first byte when what is still missing, plus
    /// [`DISK_HEADROOM`], does not fit. A disk that cannot say how much is free does not block it:
    /// the write then fails on its own.
    fn check_space(&self, entry: &ModelEntry, dir: &Path) -> Result<(), StoreError> {
        let missing = bytes_to_fetch(entry, dir);
        if missing == 0 {
            return Ok(());
        }
        self.check_room(dir, missing, entry.id)
    }

    /// Refuse to write `bytes` more into `dir` when they, plus [`DISK_HEADROOM`], do not fit. A
    /// disk that cannot say how much is free does not refuse.
    fn check_room(&self, dir: &Path, bytes: u64, what: &str) -> Result<(), StoreError> {
        let needed = bytes.saturating_add(DISK_HEADROOM);
        match self.free_space.at(dir) {
            Ok(available) if available < needed => {
                tracing::warn!(what, needed, available, "not enough free space for the download");
                Err(StoreError::NoSpace { needed, available })
            }
            Ok(_) => Ok(()),
            Err(e) => {
                tracing::warn!(what, error = %e, "free space unknown; downloading anyway");
                Ok(())
            }
        }
    }

    async fn fetch_file(
        &self,
        client: &reqwest::Client,
        entry: &ModelEntry,
        file: &ModelFile,
        dir: &Path,
        progress: &ProgressSink,
        cancel: &CancelToken,
    ) -> Result<(), StoreError> {
        let final_path = dir.join(file.name);
        if tokio::fs::metadata(&final_path).await.is_ok_and(|m| m.len() == file.size) {
            // A file under its final name passed the hash check on an earlier run, or a person put
            // it there (a manual download, docs/dictation.md §10): check it rather than trust it.
            progress(ModelInstallState::Verifying);
            let path = final_path.clone();
            let digest = tokio::task::spawn_blocking(move || sha256_file(&path)).await.map_err(|e| StoreError::Io(e.to_string()))??;
            if digest == file.sha256 {
                return Ok(());
            }
            tracing::warn!(file = file.name, "a file under its final name has the wrong sha256; downloading it again");
            tokio::fs::remove_file(&final_path).await?;
        }
        let part = dir.join(format!("{}.part", file.name));
        let mut received = tokio::fs::metadata(&part).await.map(|m| m.len()).unwrap_or(0);
        if received > file.size {
            tracing::warn!(file = file.name, received, expected = file.size, "partial file longer than the catalogue size; starting over");
            truncate(&part, 0).await?;
            received = 0;
        }
        if received == file.size {
            // A previous attempt got everything but failed (or was cancelled) before the rename:
            // check it; when it is still wrong, start over rather than fail forever.
            progress(ModelInstallState::Verifying);
            match verify_and_rename(&part, &final_path, file).await {
                Ok(()) => return Ok(()),
                Err(StoreError::Checksum { .. }) => {
                    tracing::warn!(file = file.name, "kept partial file has the wrong sha256; starting over");
                    truncate(&part, 0).await?;
                    received = 0;
                }
                Err(e) => return Err(e),
            }
        }
        // The sources that have the file: on its own, or in the package the model comes in.
        let usable: Vec<&Source> = self.sources.iter().filter(|s| s.file_url(entry, file.name).is_some() || s.package_url(entry).is_some()).collect();
        let mut last_error = StoreError::Download("没有可用的下载源".into());
        // First pass: a source with another one behind it may be dropped for being slow. Second
        // pass: the sources dropped that way, patiently — a slow source that is the only one that
        // works still finishes the download.
        let mut slow_ones = Vec::new();
        for pass in 0..2 {
            let order: Vec<usize> = if pass == 0 { (0..usable.len()).collect() } else { std::mem::take(&mut slow_ones) };
            for position in order {
                if cancel.is_cancelled() {
                    return Err(StoreError::Cancelled);
                }
                let source = usable[position];
                let slow = (pass == 0 && position + 1 < usable.len()).then_some(self.slow);
                if let (Some(url), Some(package)) = (source.package_url(entry), entry.package) {
                    // Every file still missing comes out of the package, checked.
                    let fetched = self.fetch_package(client, entry, package, &url, dir, progress, cancel, slow).await;
                    // Unpacking writes `<file>.part`s of its own: what a file source resumes is on disk.
                    received = tokio::fs::metadata(&part).await.map(|m| m.len()).unwrap_or(0).min(file.size);
                    match fetched {
                        Ok(()) => return Ok(()),
                        Err(e @ (StoreError::Cancelled | StoreError::NoSpace { .. })) => return Err(e),
                        Err(e @ StoreError::TooSlow { .. }) => {
                            tracing::info!(model = entry.id, source = %redact(&url), error = %e, "package source too slow; trying the next one");
                            slow_ones.push(position);
                            last_error = StoreError::Download(e.to_string());
                        }
                        Err(e @ StoreError::Package(_)) => {
                            tracing::warn!(model = entry.id, source = %redact(&url), error = %e, "the package cannot be used; trying the next source");
                            last_error = e;
                        }
                        Err(e) => {
                            tracing::warn!(model = entry.id, source = %redact(&url), error = %e, "package source failed; trying the next one");
                            last_error = StoreError::Download(e.to_string());
                        }
                    }
                    continue;
                }
                let Some(url) = source.file_url(entry, file.name) else { continue };
                match self.stream(client, &url, &part, Body::file(file), &mut received, progress, cancel, slow).await {
                    Ok(()) => {
                        progress(ModelInstallState::Verifying);
                        return verify_and_rename(&part, &final_path, file).await;
                    }
                    Err(StoreError::Cancelled) => return Err(StoreError::Cancelled),
                    Err(e @ StoreError::TooSlow { .. }) => {
                        tracing::info!(file = file.name, source = %redact(&url), error = %e, received, "source too slow; trying the next one");
                        slow_ones.push(position);
                        last_error = StoreError::Download(e.to_string());
                    }
                    Err(e) => {
                        tracing::warn!(file = file.name, source = %redact(&url), error = %e, received, "source failed; trying the next one");
                        last_error = StoreError::Download(e.to_string());
                    }
                }
            }
        }
        Err(last_error)
    }

    /// Fetch `entry`'s package from `url` and take every file of the model that is not in place yet
    /// out of it (docs/dictation.md §29.12). `Ok`: each of them is under its final name, its size
    /// and sha256 the catalogue's. The package downloads into `<package>.part`, resuming with a
    /// `Range` request like a file, and takes its own name once whole. A package that cannot be
    /// used is deleted. One that a cancel or the disk stopped while it was being unpacked stays,
    /// and the next download unpacks it without fetching it again; the install deletes it.
    #[allow(clippy::too_many_arguments)]
    async fn fetch_package(
        &self,
        client: &reqwest::Client,
        entry: &ModelEntry,
        package: Package,
        url: &str,
        dir: &Path,
        progress: &ProgressSink,
        cancel: &CancelToken,
        slow: Option<SlowSourcePolicy>,
    ) -> Result<(), StoreError> {
        let archive = dir.join(package.file_name());
        if !tokio::fs::metadata(&archive).await.is_ok_and(|m| m.is_file()) {
            let part = dir.join(format!("{}.part", package.file_name()));
            let mut received = tokio::fs::metadata(&part).await.map(|m| m.len()).unwrap_or(0);
            let body = Body { name: package.file_name(), size: None, limit: entry.size_bytes().saturating_mul(2), also_needs: bytes_to_fetch(entry, dir) };
            self.stream(client, url, &part, body, &mut received, progress, cancel, slow).await?;
            let (from, to) = (part, archive.clone());
            tokio::task::spawn_blocking(move || publish(&from, &to)).await.map_err(|e| StoreError::Io(e.to_string()))??;
        }
        progress(ModelInstallState::Verifying);
        let wanted: Vec<&'static ModelFile> = entry.files().iter().filter(|f| !std::fs::metadata(dir.join(f.name)).is_ok_and(|m| m.len() == f.size)).collect();
        let (from, into, stop) = (archive.clone(), dir.to_path_buf(), cancel.clone());
        let unpacked =
            tokio::task::spawn_blocking(move || unpack(&from, package.dir, &wanted, &into, &stop)).await.map_err(|e| StoreError::Io(e.to_string()))?;
        match &unpacked {
            Ok(()) => tracing::info!(model = entry.id, "model files unpacked from its package"),
            Err(e @ StoreError::Package(_)) => tracing::warn!(model = entry.id, error = %e, "deleting a package that cannot be used"),
            Err(e) => tracing::info!(model = entry.id, error = %e, "unpacking stopped; the package stays for the next try"),
        }
        if matches!(unpacked, Ok(()) | Err(StoreError::Package(_))) {
            remove_if_present(&archive).await;
        }
        unpacked
    }

    /// Stream `url` into `part`, resuming at `*received`. `Ok` means the body is complete on disk.
    #[allow(clippy::too_many_arguments)]
    async fn stream(
        &self,
        client: &reqwest::Client,
        url: &str,
        part: &Path,
        body: Body<'_>,
        received: &mut u64,
        progress: &ProgressSink,
        cancel: &CancelToken,
        slow: Option<SlowSourcePolicy>,
    ) -> Result<(), StoreError> {
        // A model file's size is the catalogue's; a package's is the server's, and its progress
        // waits for the answer.
        let mut total = body.size;
        let report = |received: u64, total: Option<u64>| {
            if let Some(total) = total {
                progress(ModelInstallState::Downloading { received, total, file: body.name.to_owned() });
            }
        };
        report(*received, total);
        let mut request = client.get(url);
        if *received > 0 {
            request = request.header(reqwest::header::RANGE, format!("bytes={}-", *received));
        }
        let mut response = tokio::select! {
            r = request.send() => r.map_err(|e| StoreError::Download(e.to_string()))?,
            () = cancel.cancelled() => return Err(StoreError::Cancelled),
        };
        let content_range =
            response.headers().get(reqwest::header::CONTENT_RANGE).and_then(|v| v.to_str().ok()).and_then(|v| v.strip_prefix("bytes ")).map(str::to_owned);
        match response.status() {
            reqwest::StatusCode::PARTIAL_CONTENT => {
                // Trust the offset only when the server confirms it.
                let confirmed = content_range.as_deref().and_then(|v| v.split('-').next()).and_then(|v| v.parse::<u64>().ok());
                if confirmed != Some(*received) {
                    tracing::warn!(file = body.name, ?confirmed, received = *received, "server resumed from a different offset; starting over");
                    truncate(part, 0).await?;
                    *received = 0;
                    return Err(StoreError::Download("range offset mismatch".into()));
                }
                total = total.or_else(|| content_range.as_deref().and_then(|v| v.rsplit('/').next()).and_then(|v| v.parse().ok()));
            }
            reqwest::StatusCode::OK => {
                if *received > 0 {
                    tracing::info!(file = body.name, "server ignored the range; starting over");
                    truncate(part, 0).await?;
                    *received = 0;
                    report(0, total);
                }
                total = total.or_else(|| response.content_length());
            }
            reqwest::StatusCode::RANGE_NOT_SATISFIABLE if body.size.is_some_and(|size| *received == size) => return Ok(()),
            // A package already whole on disk: the server answers `bytes */<its size>`.
            reqwest::StatusCode::RANGE_NOT_SATISFIABLE
                if body.size.is_none()
                    && *received > 0
                    && content_range.as_deref().and_then(|v| v.strip_prefix("*/")).and_then(|v| v.parse::<u64>().ok()) == Some(*received) =>
            {
                return Ok(());
            }
            status => return Err(StoreError::Download(format!("HTTP {status}"))),
        }
        if body.size.is_none() {
            // The package's size is known now: what is left of it, and what the install writes
            // besides it, must fit on the disk.
            if let Some(total) = total {
                self.check_room(part.parent().unwrap_or(part), total.saturating_sub(*received).saturating_add(body.also_needs), body.name)?;
            }
            report(*received, total);
        }
        let limit = total.unwrap_or(body.limit);
        let mut out = tokio::fs::OpenOptions::new().create(true).append(true).open(part).await?;
        // Rolling throughput window (see `SlowSourcePolicy`): start instant and byte count.
        let mut window = (Instant::now(), *received);
        loop {
            let chunk = tokio::select! {
                c = response.chunk() => c.map_err(|e| StoreError::Download(e.to_string()))?,
                () = cancel.cancelled() => {
                    out.flush().await?;
                    return Err(StoreError::Cancelled);
                }
            };
            let Some(chunk) = chunk else { break };
            if *received + chunk.len() as u64 > limit {
                out.flush().await?;
                truncate(part, 0).await?;
                *received = 0;
                let said = if body.size.is_some() { "the catalogue says" } else { "the server said" };
                return Err(StoreError::Download(format!("{} is longer than {said}", body.name)));
            }
            out.write_all(&chunk).await?;
            *received += chunk.len() as u64;
            report(*received, total);
            if let Some(policy) = slow {
                let elapsed = window.0.elapsed();
                if elapsed >= policy.window {
                    let bytes = *received - window.1;
                    let rate = u64::try_from(u128::from(bytes) * 1000 / elapsed.as_millis().max(1)).unwrap_or(u64::MAX);
                    if rate < policy.min_bytes_per_sec {
                        out.flush().await?;
                        return Err(StoreError::TooSlow { kib_per_sec: rate / 1024 });
                    }
                    window = (Instant::now(), *received);
                }
            }
        }
        out.flush().await?;
        match total {
            Some(total) if *received != total => Err(StoreError::Download(format!("connection closed after {} of {total} bytes", *received))),
            _ => Ok(()),
        }
    }

    /// Delete the model directory: files, `.part`s and manifest.
    pub fn remove(&self, id: &str) -> Result<(), StoreError> {
        self.entry(id)?;
        self.refuse_while_moving()?;
        let dir = self.dir(id);
        match std::fs::remove_dir_all(&dir) {
            Ok(()) => {
                tracing::info!(model = id, "model removed");
                Ok(())
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e.into()),
        }
    }
}

#[async_trait]
impl ModelManager for ModelStore {
    fn scan(&self) -> Vec<ModelState> {
        Self::scan(self)
    }

    async fn download(&self, id: &str, progress: ProgressSink, cancel: CancelToken) -> Result<ModelInstallState, ModelDownloadError> {
        Self::download(self, id, progress, cancel).await.map_err(ModelDownloadError::from)
    }

    fn remove(&self, id: &str) -> Result<(), String> {
        Self::remove(self, id).map_err(String::from)
    }

    async fn import(&self, id: &str, progress: ProgressSink) -> Result<ModelInstallState, ModelImportError> {
        Self::import(self, id, progress).await.map_err(|e| match e {
            ImportError::Incomplete { missing, mismatched } => ModelImportError::Incomplete { missing, mismatched },
            ImportError::Store(e @ StoreError::Package(_)) => ModelImportError::Package(e.into()),
            ImportError::Store(e) => ModelImportError::Failed(String::from(e)),
        })
    }

    fn root(&self) -> PathBuf {
        Self::root(self)
    }

    async fn relocate(&self, to: &Path, progress: RelocateProgress, cancel: CancelToken, commit: RelocateCommit) -> Result<Relocated, String> {
        let store = self.clone();
        let to = to.to_path_buf();
        // Gigabytes of copying: off the async workers.
        tokio::task::spawn_blocking(move || store.move_to(&to, &*progress, &cancel, &*commit))
            .await
            .map_err(|e| e.to_string())?
            .map(|leftovers| Relocated { leftovers })
            .map_err(String::from)
    }
}

/// `Installed` when the manifest is there, names this entry and version, and every file is on
/// disk with the catalogue's size and the manifest's (verified) hash; `NotInstalled` otherwise.
pub fn installed_state(dir: &Path, entry: &ModelEntry) -> ModelInstallState {
    match read_manifest(dir) {
        Some(m) if is_complete(dir, entry, &m) => ModelInstallState::Installed { path: dir.to_string_lossy().into_owned(), installed_at: m.downloaded_at },
        _ => ModelInstallState::NotInstalled,
    }
}

/// Whether `dir` holds a verified copy of `entry` (what the transcriber asks before loading).
pub fn is_installed(dir: &Path, entry: &ModelEntry) -> bool {
    installed_state(dir, entry).is_installed()
}

fn is_complete(dir: &Path, entry: &ModelEntry, manifest: &Manifest) -> bool {
    manifest.id == entry.id
        && manifest.version == CATALOGUE_VERSION
        && entry
            .files()
            .iter()
            .all(|f| manifest.files.get(f.name).is_some_and(|sha| sha == f.sha256) && std::fs::metadata(dir.join(f.name)).is_ok_and(|m| m.len() == f.size))
}

/// The manifest, or `None` when absent or unreadable (either way: not installed).
pub fn read_manifest(dir: &Path) -> Option<Manifest> {
    let bytes = std::fs::read(dir.join(MANIFEST_FILE)).ok()?;
    serde_json::from_slice(&bytes).ok()
}

/// Bytes still to download for `entry` into `dir`: every file not yet under its final name with the
/// catalogue size, less what its `.part` already holds (a `.part` longer than the file starts over).
pub fn bytes_to_fetch(entry: &ModelEntry, dir: &Path) -> u64 {
    entry
        .files()
        .iter()
        .map(|f| {
            if std::fs::metadata(dir.join(f.name)).is_ok_and(|m| m.len() == f.size) {
                return 0;
            }
            let part = std::fs::metadata(dir.join(format!("{}.part", f.name))).map_or(0, |m| m.len());
            if part <= f.size { f.size - part } else { f.size }
        })
        .sum()
}

async fn write_manifest(dir: &Path, manifest: &Manifest) -> Result<(), StoreError> {
    let tmp = dir.join(format!("{MANIFEST_FILE}.tmp"));
    let bytes = serde_json::to_vec_pretty(manifest).map_err(|e| StoreError::Io(e.to_string()))?;
    tokio::fs::write(&tmp, bytes).await?;
    let target = dir.join(MANIFEST_FILE);
    tokio::task::spawn_blocking(move || publish(&tmp, &target)).await.map_err(|e| StoreError::Io(e.to_string()))??;
    Ok(())
}

/// Give `from` its final name durably: flush its blocks to the disk, rename it over `to`, then flush
/// the directory entry. Blocking.
pub(crate) fn publish(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::OpenOptions::new().write(true).open(from)?.sync_all()?;
    std::fs::rename(from, to)?;
    sync_dir(to.parent());
    Ok(())
}

/// Flush a directory's entries (Unix). Best effort: some file systems refuse it, and the file's own
/// blocks are already on the disk. Windows has no directory handle to flush; NTFS journals the rename.
pub(crate) fn sync_dir(dir: Option<&Path>) {
    #[cfg(unix)]
    if let Some(dir) = dir
        && let Err(e) = std::fs::File::open(dir).and_then(|d| d.sync_all())
    {
        // Without its name: it can be the library's own folder, which the user may have named.
        tracing::debug!(error = %e, "directory flush refused");
    }
    #[cfg(not(unix))]
    let _ = dir;
}

async fn truncate(path: &Path, len: u64) -> Result<(), StoreError> {
    let file = tokio::fs::OpenOptions::new().create(true).truncate(false).write(true).open(path).await?;
    file.set_len(len).await?;
    Ok(())
}

/// Delete `path` when it is there (best effort: what cannot be deleted is logged).
async fn remove_if_present(path: &Path) {
    match tokio::fs::remove_file(path).await {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => tracing::warn!(file = %last_name(path), error = %e, "could not delete a leftover download"),
    }
}

/// What [`ModelStore::stream`] fetches: a model file, or the package a model comes in.
#[derive(Clone, Copy, Debug)]
struct Body<'a> {
    /// The name progress reports.
    name: &'a str,
    /// A model file's catalogue size; `None` for a package, whose size the server says.
    size: Option<u64>,
    /// The most bytes taken when the server does not say the size.
    limit: u64,
    /// A package: what the install writes besides it, checked against the free space together
    /// with what is left of the package once the server says its size.
    also_needs: u64,
}

impl<'a> Body<'a> {
    /// One file of a model.
    fn file(file: &'a ModelFile) -> Self {
        Self { name: file.name, size: Some(file.size), limit: file.size, also_needs: 0 }
    }
}

/// A reader that fails once `cancel` fires: unpacking stops at its next read.
struct Interruptible<R> {
    inner: R,
    cancel: CancelToken,
}

impl<R: Read> Read for Interruptible<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if self.cancel.is_cancelled() {
            return Err(std::io::Error::other("cancelled"));
        }
        self.inner.read(buf)
    }
}

/// Take `wanted` out of the tar.bz2 at `archive`, whose `folder` holds the model's files, into
/// `dir` (docs/dictation.md §29.12): each streams into `<file>.part` while its sha256 is computed
/// and takes its final name when its size and sha256 are the catalogue's. Members elsewhere in the
/// package, and anything but regular files, are skipped; nothing is written under a name the
/// package chose. A `.part` that does not verify is deleted, and the rest of the package is read
/// to tell a damaged package from one that holds another file. A cancel stops it at the next read.
/// Blocking.
fn unpack(archive: &Path, folder: &str, wanted: &[&ModelFile], dir: &Path, cancel: &CancelToken) -> Result<(), StoreError> {
    if wanted.is_empty() {
        return Ok(());
    }
    let reader = Interruptible { inner: std::fs::File::open(archive)?, cancel: cancel.clone() };
    let mut tar = tar::Archive::new(bzip2::read::MultiBzDecoder::new(reader));
    // A read that fails is the package's fault, unless a cancel made it fail.
    let broken = |e: std::io::Error| {
        if cancel.is_cancelled() {
            return StoreError::Cancelled;
        }
        tracing::warn!(archive = %last_name(archive), error = %e, "the package does not unpack");
        StoreError::Package(PackageProblem::Broken)
    };
    let mut left: Vec<&ModelFile> = wanted.to_vec();
    let mut members = tar.entries().map_err(broken)?;
    while let Some(member) = members.next() {
        let mut member = member.map_err(broken)?;
        if !member.header().entry_type().is_file() {
            continue;
        }
        let path = member.path().map_err(broken)?.into_owned();
        let Some(index) = left.iter().position(|f| is_member(&path, folder, f.name)) else { continue };
        let file = left.remove(index);
        let part = dir.join(format!("{}.part", file.name));
        let written = if member.size() == file.size {
            write_member(&mut member, &part, file.size, &broken).and_then(|digest| {
                if digest == file.sha256 {
                    publish(&part, &dir.join(file.name)).map(|()| true).map_err(StoreError::from)
                } else {
                    tracing::warn!(file = file.name, expected = file.sha256, actual = %digest, "sha256 mismatch in the package");
                    Ok(false)
                }
            })
        } else {
            tracing::warn!(file = file.name, size = member.size(), expected = file.size, "a file in the package is not of the catalogue size");
            Ok(false)
        };
        match written {
            Ok(true) if left.is_empty() => return Ok(()),
            Ok(true) => {}
            Ok(false) => {
                let _ = std::fs::remove_file(&part);
                // Another file, or a damaged package? Every byte of the rest says which.
                drop(member);
                for rest in members {
                    std::io::copy(&mut rest.map_err(broken)?, &mut std::io::sink()).map_err(broken)?;
                }
                std::io::copy(&mut tar.into_inner(), &mut std::io::sink()).map_err(broken)?;
                return Err(StoreError::Package(PackageProblem::Mismatched { files: vec![file.name.to_owned()] }));
            }
            Err(e) => {
                let _ = std::fs::remove_file(&part);
                return Err(e);
            }
        }
    }
    Err(StoreError::Package(PackageProblem::Missing { files: left.iter().map(|f| f.name.to_owned()).collect() }))
}

/// Whether the package member at `path` is `name` directly inside `folder` (a leading `./` aside).
fn is_member(path: &Path, folder: &str, name: &str) -> bool {
    let mut parts = path.components().filter(|c| !matches!(c, std::path::Component::CurDir));
    matches!(
        (parts.next(), parts.next(), parts.next()),
        (Some(std::path::Component::Normal(d)), Some(std::path::Component::Normal(n)), None) if d == folder && n == name
    )
}

/// Copy one package member of `size` bytes into `part` and return its sha256 (lower-case hex).
fn write_member(member: &mut impl Read, part: &Path, size: u64, broken: &impl Fn(std::io::Error) -> StoreError) -> Result<String, StoreError> {
    let mut out = std::fs::File::create(part)?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 1 << 16];
    let mut copied = 0u64;
    loop {
        let n = member.read(&mut buf).map_err(broken)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        out.write_all(&buf[..n])?;
        copied += n as u64;
    }
    if copied != size {
        // The package ended inside the file.
        return Err(StoreError::Package(PackageProblem::Broken));
    }
    Ok(hex_lower(&hasher.finalize()))
}

/// sha256 of `part` on a blocking thread; on a match the file takes its final name ([`publish`]).
async fn verify_and_rename(part: &Path, final_path: &Path, file: &ModelFile) -> Result<(), StoreError> {
    let path = part.to_path_buf();
    let digest = tokio::task::spawn_blocking(move || sha256_file(&path)).await.map_err(|e| StoreError::Io(e.to_string()))??;
    if digest != file.sha256 {
        tracing::warn!(file = file.name, expected = file.sha256, actual = %digest, "sha256 mismatch; keeping the partial file");
        return Err(StoreError::Checksum { file: file.name.to_owned() });
    }
    let (from, to) = (part.to_path_buf(), final_path.to_path_buf());
    tokio::task::spawn_blocking(move || publish(&from, &to)).await.map_err(|e| StoreError::Io(e.to_string()))??;
    Ok(())
}

/// Lower-case hex sha256 of a whole file.
pub fn sha256_file(path: &Path) -> Result<String, StoreError> {
    let mut file = std::fs::File::open(path)?;
    file.seek(SeekFrom::Start(0))?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex_lower(&hasher.finalize()))
}

fn hex_lower(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn now_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// Host + path only, so a log line never carries a query string.
fn redact(url: &str) -> String {
    url.split('?').next().unwrap_or(url).to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sources_build_the_documented_urls_in_order() {
        let paraformer = crate::catalogue::entry("paraformer-zh").unwrap();
        let repo = paraformer.repo;
        assert_eq!(
            Source::Base("https://mirror.example.test/".into()).file_url(paraformer, "tokens.txt").unwrap(),
            format!("https://mirror.example.test/{repo}/tokens.txt")
        );
        assert_eq!(
            Source::HfResolve("https://huggingface.co".into()).file_url(paraformer, "model.int8.onnx").unwrap(),
            format!("https://huggingface.co/{repo}/resolve/main/model.int8.onnx")
        );
        assert_eq!(Source::Release("https://github.com".into()).file_url(paraformer, "tokens.txt"), None, "a release host serves packages only");
        assert_eq!(Source::Release("https://github.com".into()).package_url(paraformer), None, "Paraformer has no package");
        // The streaming model (§29.12): the build's mirror file by file, then sherpa-onnx's release
        // package; Hugging Face no longer has it.
        let streaming = crate::catalogue::streaming_entry();
        assert_eq!(
            Source::Base("https://mirror.example.test".into()).file_url(streaming, "tokens.txt").unwrap(),
            format!("https://mirror.example.test/{}/tokens.txt", streaming.repo)
        );
        assert_eq!(Source::HfResolve("https://huggingface.co".into()).file_url(streaming, "tokens.txt"), None);
        assert_eq!(Source::HfResolve("https://hf-mirror.com".into()).package_url(streaming), None);
        assert_eq!(
            Source::Release("https://github.com/".into()).package_url(streaming).unwrap(),
            "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-x-asr-480ms-streaming-zipformer-transducer-zh-en-punct-int8-2026-06-05.tar.bz2"
        );
        // docs/dictation.md §10.10: a model under terms never comes from the build's own mirror,
        // only from the public sources, which is also what its card lists for a manual download.
        let med = crate::catalogue::entry("medasr").unwrap();
        assert_eq!(Source::Base("https://mirror.example.test".into()).file_url(med, "medasr-Q8_0.gguf"), None);
        assert_eq!(
            Source::HfResolve("https://huggingface.co".into()).file_url(med, "medasr-Q8_0.gguf").unwrap(),
            "https://huggingface.co/handy-computer/medasr-gguf/resolve/main/medasr-Q8_0.gguf"
        );
        let store = ModelStore::with_sources(
            std::env::temp_dir().join("voltip-store-urls-test"),
            crate::catalogue::CATALOGUE,
            vec![Source::Base("https://mirror.example.test".into()), Source::HfResolve("https://huggingface.co".into())],
        );
        assert_eq!(store.public_urls(med, "medasr-Q8_0.gguf"), ["https://huggingface.co/handy-computer/medasr-gguf/resolve/main/medasr-Q8_0.gguf"]);
        let defaults = Source::defaults();
        let public: Vec<&Source> = defaults.iter().rev().take(3).collect();
        assert_eq!(public[2], &Source::HfResolve("https://huggingface.co".into()), "huggingface.co before its mirror");
        assert_eq!(public[1], &Source::HfResolve("https://hf-mirror.com".into()));
        assert_eq!(public[0], &Source::Release(release_base().into()), "the release host last");
        assert_eq!(RELEASE_BASE_URL, "https://github.com");
        assert_eq!(release_base(), option_env!("VOLTIP_MODEL_RELEASE_BASE_URL").map_or(RELEASE_BASE_URL, str::trim));
        assert_eq!(MODEL_RELEASE_BASE_URL_ENV, "VOLTIP_MODEL_RELEASE_BASE_URL");
        assert!(defaults.len() == 3 || matches!(defaults[0], Source::Base(_)), "an optional build mirror comes first");
        assert_eq!(MODEL_BASE_URL_ENV, "VOLTIP_MODEL_BASE_URL");
        assert_eq!(redact("https://h.test/a/b?token=x"), "https://h.test/a/b");
        assert_eq!(hex_lower(&[0, 255, 16]), "00ff10");
        assert_eq!(StoreError::UnknownModel("x".into()).to_string(), "目录中没有 x");
        assert_eq!(String::from(StoreError::Checksum { file: "f".into() }), "sha256 mismatch: f");
        assert_eq!(StoreError::from(std::io::Error::other("disk")), StoreError::Io("disk".into()));
    }

    #[test]
    fn manifest_roundtrips_and_decides_installed() {
        let dir = tempfile::tempdir().unwrap();
        let entry = crate::catalogue::entry("paraformer-zh").unwrap();
        let (model_file, tokens_file) = (entry.file("model.int8.onnx").unwrap(), entry.file("tokens.txt").unwrap());
        let model_dir = dir.path().join(entry.id);
        std::fs::create_dir_all(&model_dir).unwrap();
        assert_eq!(installed_state(&model_dir, entry), ModelInstallState::NotInstalled);
        // Files of the right size but no manifest: not installed (never verified).
        for f in entry.files() {
            let file = std::fs::File::create(model_dir.join(f.name)).unwrap();
            file.set_len(f.size).unwrap();
        }
        assert!(!is_installed(&model_dir, entry));
        let manifest = Manifest {
            id: entry.id.into(),
            version: CATALOGUE_VERSION,
            downloaded_at: 1_758_700_000,
            files: entry.files().iter().map(|f| (f.name.to_owned(), f.sha256.to_owned())).collect(),
        };
        std::fs::write(model_dir.join(MANIFEST_FILE), serde_json::to_vec(&manifest).unwrap()).unwrap();
        assert_eq!(read_manifest(&model_dir), Some(manifest.clone()));
        assert_eq!(
            installed_state(&model_dir, entry),
            ModelInstallState::Installed { path: model_dir.to_string_lossy().into_owned(), installed_at: 1_758_700_000 }
        );
        // A file that shrank, a foreign manifest, an old version, a wrong hash: all not installed.
        std::fs::File::create(model_dir.join(tokens_file.name)).unwrap().set_len(tokens_file.size - 1).unwrap();
        assert!(!is_installed(&model_dir, entry));
        std::fs::File::create(model_dir.join(tokens_file.name)).unwrap().set_len(tokens_file.size).unwrap();
        assert!(is_installed(&model_dir, entry));
        let other = Manifest { id: "sense-voice-small".into(), ..manifest.clone() };
        std::fs::write(model_dir.join(MANIFEST_FILE), serde_json::to_vec(&other).unwrap()).unwrap();
        assert!(!is_installed(&model_dir, entry));
        let old = Manifest { version: CATALOGUE_VERSION + 1, ..manifest.clone() };
        std::fs::write(model_dir.join(MANIFEST_FILE), serde_json::to_vec(&old).unwrap()).unwrap();
        assert!(!is_installed(&model_dir, entry));
        let mut bad = manifest.clone();
        bad.files.insert(model_file.name.into(), "00".repeat(32));
        std::fs::write(model_dir.join(MANIFEST_FILE), serde_json::to_vec(&bad).unwrap()).unwrap();
        assert!(!is_installed(&model_dir, entry));
        std::fs::write(model_dir.join(MANIFEST_FILE), b"not json").unwrap();
        assert_eq!(read_manifest(&model_dir), None);
        // The store's scan reports every catalogue entry.
        let store = ModelStore::new(dir.path());
        assert_eq!(store.root(), dir.path());
        assert_eq!(store.catalogue().len(), CATALOGUE.len());
        assert!(store.sources().len() >= 2);
        assert!(!store.auxiliary_wanted(), "auxiliary entries are not wanted until the setting says so");
        let scan = store.scan();
        assert_eq!(scan.len(), CATALOGUE.len() - 1, "the auxiliary VAD entry is not a card");
        assert!(scan.iter().all(|m| m.state == ModelInstallState::NotInstalled && !m.active && !m.is_vad()));
        let all = store.scan_all();
        assert_eq!(all.len(), CATALOGUE.len());
        assert_eq!(all.iter().filter(|m| m.is_vad()).count(), 1);
        assert_eq!(store.install_state(crate::catalogue::VAD_MODEL_ID).unwrap(), ModelInstallState::NotInstalled);
        assert_eq!(store.install_state("paraformer-zh").unwrap(), ModelInstallState::NotInstalled);
        assert_eq!(store.install_state("ghost"), Err(StoreError::UnknownModel("ghost".into())));
        assert_eq!(store.remove("ghost"), Err(StoreError::UnknownModel("ghost".into())));
        assert_eq!(store.remove("paraformer-zh"), Ok(()));
        assert!(!model_dir.exists());
        assert_eq!(store.remove("paraformer-zh"), Ok(()), "removing an absent model is fine");
        assert_eq!(sha256_file(&dir.path().join("missing")).unwrap_err().to_string().split(':').next(), Some("io"));
        std::fs::write(dir.path().join("abc"), b"abc").unwrap();
        assert_eq!(sha256_file(&dir.path().join("abc")).unwrap(), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }
}
