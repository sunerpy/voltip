//! The terms a local model comes under (docs/dictation.md §10.10). Google's MedASR is published
//! under the Health AI Developer Foundations terms: the app shows their key points and links before
//! the download, and the person's agreement is kept here, for this computer. Like the models'
//! location (§10.9) it sits in its own file under the data directory, `model-terms.json`, not in the
//! settings a phone mirrors or a backup carries: a download on this computer is what it covers.

use std::collections::BTreeMap;
use std::io::Write as _;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::logged;
use crate::models::ModelState;

/// The file under the data directory.
pub const TERMS_FILE: &str = "model-terms.json";
/// Bumped when the file's meaning changes; another schema reads as nothing agreed.
const SCHEMA: u32 = 1;

/// Terms a model is published under.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ModelTerms {
    /// Google's Health AI Developer Foundations terms of use (MedASR).
    HaiDef,
}

impl ModelTerms {
    /// The key in [`TERMS_FILE`] and on the wire.
    pub fn key(self) -> &'static str {
        match self {
            Self::HaiDef => "hai_def",
        }
    }

    /// The terms of use.
    pub fn terms_url(self) -> &'static str {
        match self {
            Self::HaiDef => "https://developers.google.com/health-ai-developer-foundations/terms",
        }
    }

    /// The policy of what the model must not be used for.
    pub fn policy_url(self) -> &'static str {
        match self {
            Self::HaiDef => "https://developers.google.com/health-ai-developer-foundations/prohibited-use-policy",
        }
    }
}

/// `ModelState.terms`: the terms a model comes under and whether they were agreed to on this
/// computer.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ModelTermsView {
    /// Which terms.
    pub kind: ModelTerms,
    /// Agreed to on this computer ([`accepted`]); a scan of the library says `false`, the core
    /// fills it in ([`fill`]).
    pub accepted: bool,
}

#[derive(Default, Serialize, Deserialize)]
struct TermsFile {
    schema: u32,
    #[serde(default)]
    accepted: BTreeMap<String, Agreed>,
}

#[derive(Serialize, Deserialize)]
struct Agreed {
    /// When, in seconds since the Unix epoch.
    at: u64,
}

fn read(data_dir: &Path) -> TermsFile {
    let path = data_dir.join(TERMS_FILE);
    let bytes = match std::fs::read(&path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return TermsFile::default(),
        Err(e) => {
            tracing::warn!(error = %e, "the models' terms could not be read; reading as not agreed");
            return TermsFile::default();
        }
    };
    match serde_json::from_slice::<TermsFile>(&bytes) {
        Ok(file) if file.schema == SCHEMA => file,
        Ok(file) => {
            tracing::warn!(schema = file.schema, "the models' terms have an unknown schema; reading as not agreed");
            TermsFile::default()
        }
        Err(e) => {
            tracing::warn!(error = %logged::json(&e), "the models' terms are not valid; reading as not agreed");
            TermsFile::default()
        }
    }
}

/// Whether `terms` were agreed to on this computer. No file, an unreadable one or another schema
/// read as not agreed: the app then asks again.
pub fn accepted(data_dir: &Path, terms: ModelTerms) -> bool {
    read(data_dir).accepted.contains_key(terms.key())
}

/// Record that `terms` were agreed to at `now_secs`, through a temporary file renamed into place.
pub fn accept(data_dir: &Path, terms: ModelTerms, now_secs: u64) -> std::io::Result<()> {
    let mut file = read(data_dir);
    file.schema = SCHEMA;
    file.accepted.insert(terms.key().to_owned(), Agreed { at: now_secs });
    std::fs::create_dir_all(data_dir)?;
    let path = data_dir.join(TERMS_FILE);
    let bytes = serde_json::to_vec_pretty(&file).map_err(std::io::Error::other)?;
    let tmp = path.with_extension("json.tmp");
    let written = std::fs::File::create(&tmp).and_then(|mut out| {
        out.write_all(&bytes)?;
        out.sync_all()
    });
    if let Err(e) = written.and_then(|()| std::fs::rename(&tmp, &path)) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    Ok(())
}

/// Fill in `accepted` for every model of `library` that comes under terms, from the record under
/// `data_dir`: the one place the library's view learns it, at the start and after every scan.
pub fn fill(library: &mut [ModelState], data_dir: &Path) {
    for model in library {
        if let Some(view) = &mut model.terms {
            view.accepted = accepted(data_dir, view.kind);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_agreement_is_kept_and_a_broken_file_reads_as_none() {
        let dir = tempfile::tempdir().unwrap();
        assert!(!accepted(dir.path(), ModelTerms::HaiDef), "nothing agreed yet");
        accept(dir.path(), ModelTerms::HaiDef, 1_796_000_000).unwrap();
        assert!(accepted(dir.path(), ModelTerms::HaiDef));
        let written: serde_json::Value = serde_json::from_slice(&std::fs::read(dir.path().join(TERMS_FILE)).unwrap()).unwrap();
        assert_eq!(written, serde_json::json!({ "schema": 1, "accepted": { "hai_def": { "at": 1_796_000_000_u64 } } }));
        assert!(!dir.path().join("model-terms.json.tmp").exists());
        // Agreeing again keeps one record, with the new time.
        accept(dir.path(), ModelTerms::HaiDef, 1_796_000_100).unwrap();
        assert!(accepted(dir.path(), ModelTerms::HaiDef));
        for broken in [&b"not json"[..], br#"{"schema":2,"accepted":{"hai_def":{"at":1}}}"#, br#"{"accepted":{"hai_def":{"at":1}}}"#] {
            std::fs::write(dir.path().join(TERMS_FILE), broken).unwrap();
            assert!(!accepted(dir.path(), ModelTerms::HaiDef), "{}", String::from_utf8_lossy(broken));
        }
    }

    #[test]
    fn the_terms_point_at_googles_pages() {
        assert_eq!(ModelTerms::HaiDef.key(), "hai_def");
        assert_eq!(serde_json::to_value(ModelTerms::HaiDef).unwrap(), "hai_def");
        assert!(ModelTerms::HaiDef.terms_url().starts_with("https://developers.google.com/health-ai-developer-foundations/"));
        assert!(ModelTerms::HaiDef.policy_url().ends_with("/prohibited-use-policy"));
    }
}
