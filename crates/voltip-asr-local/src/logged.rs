//! What the log says of a folder and of an engine's words. The models can be in a folder the user
//! chose: its name and the names above it are never logged. The interface keeps the whole path.

use std::path::Path;

/// The last name of `path`: a file of the catalogue or a model's folder, which is all a line about
/// either needs. Never for the library's own folder, whose name can be the user's.
pub(crate) fn last_name(path: &Path) -> String {
    path.file_name().map_or_else(|| "?".to_owned(), |name| name.to_string_lossy().into_owned())
}

/// An engine's words about a model in `dir`, without the folder: `load <dir>/model.gguf: …` keeps
/// the file and the reason.
pub(crate) fn without_dir(words: &str, dir: &Path) -> String {
    let dir = dir.to_string_lossy();
    if dir.is_empty() { words.to_owned() } else { words.replace(&*dir, "…") }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_path_is_told_by_its_last_name() {
        assert_eq!(last_name(&Path::new("chosen").join("qwen3-asr-0.6b")), "qwen3-asr-0.6b");
        assert_eq!(last_name(Path::new("/")), "?");
    }

    #[test]
    fn the_folder_goes_and_the_reason_stays() {
        let dir = Path::new("chosen").join("tiny");
        let words = format!("load {}: bad magic", dir.join("tiny.gguf").display());
        assert_eq!(without_dir(&words, &dir), format!("load …{}tiny.gguf: bad magic", std::path::MAIN_SEPARATOR));
        assert_eq!(without_dir("onnxruntime: bad model", &dir), "onnxruntime: bad model");
        assert_eq!(without_dir("no folder", Path::new("")), "no folder");
    }
}
