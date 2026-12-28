#![allow(clippy::unwrap_used, clippy::expect_used)]
//! A model under terms (docs/dictation.md §10.10), MedASR under Google's HAI-DEF terms: it comes
//! only from its public sources, never from the build's own mirror; the desktop's command line
//! downloads it only once the terms were agreed to in the app, and `voltip-server` neither lists
//! nor downloads it.

use std::path::Path;
use std::time::Duration;

use sha2::{Digest as _, Sha256};
use voltip_asr_local::catalogue::{Markup, ModelTerms};
use voltip_asr_local::cli::{self, ExitCode, TermsRule};
use voltip_asr_local::{Capability, Engine, ModelEntry, ModelFile, ModelStore, Source, Tier};
use voltip_core::{CancelToken, model_terms};
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

const ID: &str = "tiny-medical";
const REPO: &str = "test/tiny-medical";
const FILE: &str = "tiny-medical.gguf";

fn content() -> Vec<u8> {
    (0..4096u32).map(|i| (i * 7 % 251) as u8).collect()
}

fn catalogue() -> &'static [ModelEntry] {
    let sha256: &'static str = Box::leak(Sha256::digest(content()).iter().map(|b| format!("{b:02x}")).collect::<String>().into_boxed_str());
    let files: &'static [ModelFile] = Box::leak(vec![ModelFile { name: FILE, size: content().len() as u64, sha256 }].into_boxed_slice());
    Box::leak(
        vec![ModelEntry {
            id: ID,
            name: "Tiny medical",
            engine: Engine::TranscribeCpp,
            tier: Tier::Medical,
            capabilities: &[Capability::Offline],
            languages: &["en"],
            description: "test",
            recommended: false,
            repo: REPO,
            package: None,
            files,
            max_piece: Duration::from_secs(30),
            terms: Some(ModelTerms::HaiDef),
            markup: Markup::MedAsr,
        }]
        .into_boxed_slice(),
    )
}

/// A mirror of the repo trees (`<base>/<repo>/<file>`) and a Hugging Face (`…/resolve/main/…`)
/// that both have the file.
async fn servers() -> (MockServer, MockServer) {
    let mirror = MockServer::start().await;
    Mock::given(method("GET")).and(path(format!("/{REPO}/{FILE}"))).respond_with(ResponseTemplate::new(200).set_body_bytes(content())).mount(&mirror).await;
    let hugging_face = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path(format!("/{REPO}/resolve/main/{FILE}")))
        .respond_with(ResponseTemplate::new(200).set_body_bytes(content()))
        .mount(&hugging_face)
        .await;
    (mirror, hugging_face)
}

fn store(root: &Path, mirror: &MockServer, hugging_face: &MockServer) -> ModelStore {
    ModelStore::with_sources(root, catalogue(), vec![Source::Base(mirror.uri()), Source::HfResolve(hugging_face.uri())])
}

async fn asked(server: &MockServer) -> Vec<String> {
    server.received_requests().await.unwrap().iter().map(|r| r.url.path().to_owned()).collect()
}

/// The build's mirror comes first for every other model; for one under terms it is not asked even
/// when it has the file: the download comes from Hugging Face.
#[tokio::test]
async fn a_model_under_terms_never_comes_from_the_build_mirror() {
    let (mirror, hugging_face) = servers().await;
    let root = tempfile::tempdir().unwrap();
    let store = store(root.path(), &mirror, &hugging_face);
    let entry = &catalogue()[0];
    assert_eq!(store.public_urls(entry, FILE), [format!("{}/{REPO}/resolve/main/{FILE}", hugging_face.uri())], "the card names no mirror address");
    let state = store.download(ID, std::sync::Arc::new(|_| {}), CancelToken::new()).await.unwrap();
    assert!(state.is_installed(), "{state:?}");
    assert!(asked(&mirror).await.is_empty(), "the build's mirror was asked: {:?}", asked(&mirror).await);
    assert_eq!(asked(&hugging_face).await, [format!("/{REPO}/resolve/main/{FILE}")]);
}

fn download(store: &ModelStore, terms: TermsRule<'_>) -> (ExitCode, String, String) {
    let (mut out, mut err) = (Vec::new(), Vec::new());
    let code = cli::download_model(store, ID, terms, &mut out, &mut err);
    (code, String::from_utf8(out).unwrap(), String::from_utf8(err).unwrap())
}

/// `voltip --download-model` downloads a model under terms once they were agreed to in the app on
/// this computer, and refuses before fetching anything until then; `voltip-server
/// --download-model` never does.
#[test]
fn the_command_line_downloads_a_model_under_terms_only_where_it_may() {
    let rt = tokio::runtime::Runtime::new().unwrap();
    let (mirror, hugging_face) = rt.block_on(servers());
    let root = tempfile::tempdir().unwrap();
    let data = tempfile::tempdir().unwrap();
    let store = store(root.path(), &mirror, &hugging_face);

    let (code, out, err) = download(&store, TermsRule::Withheld);
    assert_eq!((code, out.as_str()), (ExitCode::BadInput, ""), "{err}");
    assert_eq!(err, format!("voltip: {ID}: 按 Google HAI-DEF 使用条款，这个模型不通过语音服务提供\n"));

    let (code, out, err) = download(&store, TermsRule::AgreedIn(data.path()));
    assert_eq!((code, out.as_str()), (ExitCode::Failed, ""), "{err}");
    assert!(err.starts_with(&format!("voltip: {ID}: 需要先同意该模型的使用条款")), "{err}");
    assert!(err.contains("「AI 与模型 › 语音模型 › 本机」"), "it says where to agree: {err}");
    assert!(rt.block_on(asked(&hugging_face)).is_empty() && rt.block_on(asked(&mirror)).is_empty(), "nothing was fetched");
    assert!(!root.path().join(ID).exists());

    model_terms::accept(data.path(), ModelTerms::HaiDef, 1_796_000_000).unwrap();
    let (code, out, err) = download(&store, TermsRule::AgreedIn(data.path()));
    assert_eq!(code, ExitCode::Ok, "{err}");
    assert_eq!(out, format!("{ID}\tinstalled\t{}\n", root.path().join(ID).display()));
    assert!(rt.block_on(asked(&mirror)).is_empty());
}

/// `--list-models` of the real catalogue: the desktop lists MedASR, the service does not.
#[test]
fn the_service_does_not_list_a_model_under_terms() {
    let root = tempfile::tempdir().unwrap();
    let data = tempfile::tempdir().unwrap();
    let ids = |terms: TermsRule<'_>| {
        let mut out = Vec::new();
        assert_eq!(cli::list_models(root.path(), terms, &mut out), ExitCode::Ok);
        String::from_utf8(out).unwrap().lines().map(|l| l.split('\t').next().unwrap().to_owned()).collect::<Vec<_>>()
    };
    let desktop = ids(TermsRule::AgreedIn(data.path()));
    let service = ids(TermsRule::Withheld);
    assert!(desktop.iter().any(|id| id == "medasr"), "{desktop:?}");
    assert!(!service.iter().any(|id| id == "medasr"), "{service:?}");
    assert_eq!(desktop.into_iter().filter(|id| id != "medasr").collect::<Vec<_>>(), service, "nothing else differs");
}
