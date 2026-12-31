//! `scenes.json` in the app data directory (docs/dictation.md §18.1), on the shared list
//! persistence of [`crate::list_file`]: every mutation validates the whole new list, writes it
//! atomically and only then replaces the list in memory; a file that cannot be used is moved aside
//! to `scenes.json.corrupt-<unix seconds>` (never deleted) and the store starts empty.
//!
//! On a desktop the list always holds the built-in scenes (§18.10): opening appends a category the
//! file lacks, switched off and after everything else, and writes the list back; nothing already
//! stored changes. They cannot be deleted or renamed, and [`SceneStore::restore`] puts their
//! defaults back.

use std::collections::BTreeMap;
use std::path::Path;

use serde::{Deserialize, Serialize};
use uuid::Uuid;
use voltip_protocol::Platform;

use super::{BuiltinScene, Scene, SceneDraft, SceneError, check_scenes, has_builtin_scenes, scenes_need_apps, validate_scene_draft_with};
use crate::list_file::{ListFile, permute};
use crate::logged;

/// File name of the scene list inside the app data directory.
pub const SCENES_FILE_NAME: &str = "scenes.json";
/// On-disk schema.
pub const SCENES_SCHEMA: u16 = 1;

#[derive(Serialize, Deserialize)]
struct ScenesFile {
    schema: u16,
    scenes: Vec<Scene>,
    // A sibling field keeps this document readable by older installations: SceneOverrides
    // rejects unknown keys. A downgrade can lose only these links when it edits the file.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    dictionary_links: DictionaryLinks,
}

fn unknown_scene(id: Uuid) -> SceneError {
    SceneError::Invalid(format!("没有 id 为 {id} 的场景"))
}

fn scene_from(draft: SceneDraft, id: Uuid, created_at_ms: u64, now_ms: u64, builtin: Option<BuiltinScene>) -> Scene {
    Scene { id, name: draft.name, enabled: draft.enabled, matching: draft.matching, overrides: draft.overrides, created_at_ms, updated_at_ms: now_ms, builtin }
}

/// Desktop installations that do not yet support linked dictionaries reject unknown
/// scene overrides. Both the settings file and version 1 backups extend the parent object.
pub(crate) type DictionaryLinks = BTreeMap<Uuid, Vec<Uuid>>;

pub(crate) fn split_dictionary_links(scenes: &[Scene]) -> (Vec<Scene>, DictionaryLinks) {
    let mut scenes = scenes.to_vec();
    let mut links = DictionaryLinks::new();
    for scene in &mut scenes {
        if !scene.overrides.dictionary_ids.is_empty() {
            links.insert(scene.id, std::mem::take(&mut scene.overrides.dictionary_ids));
        }
    }
    (scenes, links)
}

pub(crate) fn join_dictionary_links(scenes: &mut [Scene], mut links: DictionaryLinks) -> bool {
    for scene in scenes {
        if let Some(ids) = links.remove(&scene.id) {
            if !scene.overrides.dictionary_ids.is_empty() || ids.is_empty() {
                return false;
            }
            scene.overrides.dictionary_ids = ids;
        }
        if !crate::vocabulary::valid_selection(&scene.overrides.dictionary_ids) {
            return false;
        }
    }
    links.is_empty()
}

fn scenes_of(mut file: ScenesFile) -> Option<Vec<Scene>> {
    (file.schema == SCENES_SCHEMA && join_dictionary_links(&mut file.scenes, file.dictionary_links)).then_some(file.scenes)
}

/// A stored list is usable when every scene is in its normalised form for `platform` and the list
/// keeps the rules.
fn check_stored_scenes(scenes: &[Scene], platform: Platform) -> Result<(), String> {
    let valid = || -> Result<(), SceneError> {
        for s in scenes {
            let draft = SceneDraft::from(s);
            if validate_scene_draft_with(&draft, s.builtin.is_none() && scenes_need_apps(platform))? != draft {
                return Err(SceneError::Invalid(format!("场景「{}」不是规范形式", s.name)));
            }
        }
        check_scenes(scenes)
    };
    valid().map_err(|e| e.to_string())
}

/// The built-in categories `scenes` lacks on `platform` (none where there are no built-in scenes).
fn missing_builtin(scenes: &[Scene], platform: Platform) -> Vec<BuiltinScene> {
    if !has_builtin_scenes(platform) {
        return Vec::new();
    }
    BuiltinScene::ALL.into_iter().filter(|c| !scenes.iter().any(|s| s.builtin == Some(*c))).collect()
}

/// A new built-in scene of `category` with its defaults for `platform`.
fn builtin_scene(category: BuiltinScene, platform: Platform, now_ms: u64) -> Scene {
    scene_from(category.template(platform), Uuid::new_v4(), now_ms, now_ms, Some(category))
}

/// The scenes (`scenes.json`), in matching order.
#[derive(Debug)]
pub struct SceneStore {
    file: ListFile,
    scenes: Vec<Scene>,
    /// Whose default applications the built-in scenes get (the host's).
    platform: Platform,
}

impl SceneStore {
    /// Open `dir/scenes.json` on this host; the second value is the notice for the UI when the file
    /// could not be used (a scene that does not validate, or is not in its normalised form, counts
    /// as unusable).
    pub fn open(dir: &Path) -> (Self, Option<String>) {
        Self::open_on(dir, Platform::current(), crate::now_ms())
    }

    /// [`Self::open`] for `platform`, filling in the built-in scenes a desktop lacks at `now_ms`.
    pub fn open_on(dir: &Path, platform: Platform, now_ms: u64) -> (Self, Option<String>) {
        let (file, scenes, notice) = ListFile::load(dir, SCENES_FILE_NAME, SCENES_SCHEMA, scenes_of, |scenes: &[Scene]| check_stored_scenes(scenes, platform));
        let mut store = Self { file, scenes, platform };
        store.fill_builtin(now_ms);
        (store, notice)
    }

    /// The scenes of `dir/scenes.json` for `platform`, read with the same checks as
    /// [`Self::open_on`] and no side effect (docs/dictation.md §23): a built-in category the file
    /// lacks is added in memory only (switched off, after the rest, a fresh id each read), and a
    /// file that cannot be used is reported and left where it is.
    pub fn read_on(dir: &Path, platform: Platform, now_ms: u64) -> Result<Vec<Scene>, String> {
        let mut scenes = ListFile::read(dir, SCENES_FILE_NAME, SCENES_SCHEMA, scenes_of, |scenes: &[Scene]| check_stored_scenes(scenes, platform))?;
        scenes.extend(missing_builtin(&scenes, platform).into_iter().map(|category| builtin_scene(category, platform, now_ms)));
        Ok(scenes)
    }

    /// Append the built-in categories the list lacks and write the list back, so
    /// their ids stay the same from one launch to the next. A list that cannot be written keeps them
    /// in memory for this run.
    fn fill_builtin(&mut self, now_ms: u64) {
        let missing = missing_builtin(&self.scenes, self.platform);
        if missing.is_empty() {
            return;
        }
        let mut scenes = self.scenes.clone();
        for category in &missing {
            scenes.push(builtin_scene(*category, self.platform, now_ms));
        }
        let names: Vec<&str> = missing.iter().map(|c| c.as_str()).collect();
        match self.commit(scenes.clone()) {
            Ok(()) => tracing::info!(?names, "built-in scenes added"),
            Err(e) => {
                tracing::warn!(error = %logged::scene(&e), ?names, "built-in scenes could not be saved; they are kept for this run");
                self.scenes = scenes;
            }
        }
    }

    /// Current scenes, in matching order.
    pub fn scenes(&self) -> &[Scene] {
        &self.scenes
    }

    fn commit(&mut self, scenes: Vec<Scene>) -> Result<(), SceneError> {
        check_scenes(&scenes)?;
        let (plain, dictionary_links) = split_dictionary_links(&scenes);
        let file = ScenesFile { schema: SCENES_SCHEMA, scenes: plain, dictionary_links };
        self.file.save(&file).map_err(SceneError::Store)?;
        self.scenes = scenes;
        Ok(())
    }

    /// Add a new scene of the user's before the first built-in one (the user's scenes match first
    /// unless the user moves them), at the end when there is none; returns its id.
    pub fn add(&mut self, draft: &SceneDraft, now_ms: u64) -> Result<Uuid, SceneError> {
        let draft = validate_scene_draft_with(draft, scenes_need_apps(self.platform))?;
        let id = Uuid::new_v4();
        let mut scenes = self.scenes.clone();
        let at = scenes.iter().position(|s| s.builtin.is_some()).unwrap_or(scenes.len());
        scenes.insert(at, scene_from(draft, id, now_ms, now_ms, None));
        self.commit(scenes)?;
        Ok(id)
    }

    /// Replace a scene's name, flag, match and overrides (id, position, creation time and a
    /// built-in scene's category stay). A built-in scene may list no application but keeps its name.
    pub fn update(&mut self, id: Uuid, draft: &SceneDraft, now_ms: u64) -> Result<(), SceneError> {
        let mut scenes = self.scenes.clone();
        let Some(scene) = scenes.iter_mut().find(|s| s.id == id) else { return Err(unknown_scene(id)) };
        let draft = validate_scene_draft_with(draft, scene.builtin.is_none() && scenes_need_apps(self.platform))?;
        if scene.builtin.is_some() && draft.name != scene.name {
            return Err(SceneError::Invalid("内置场景不能改名".into()));
        }
        *scene = scene_from(draft, id, scene.created_at_ms, now_ms, scene.builtin);
        self.commit(scenes)
    }

    /// Delete a scene of the user's; a built-in one can only be switched off.
    pub fn remove(&mut self, id: Uuid) -> Result<(), SceneError> {
        let Some(scene) = self.scenes.iter().find(|s| s.id == id) else { return Err(unknown_scene(id)) };
        if scene.builtin.is_some() {
            return Err(SceneError::Invalid("内置场景不能删除，可以关闭".into()));
        }
        let scenes = self.scenes.iter().filter(|s| s.id != id).cloned().collect();
        self.commit(scenes)
    }

    /// Put a built-in scene's applications and overrides back to its defaults (its switch, place
    /// and id stay).
    pub fn restore(&mut self, id: Uuid, now_ms: u64) -> Result<(), SceneError> {
        let mut scenes = self.scenes.clone();
        let Some(scene) = scenes.iter_mut().find(|s| s.id == id) else { return Err(unknown_scene(id)) };
        let Some(category) = scene.builtin else { return Err(SceneError::Invalid("只有内置场景可以恢复默认".into())) };
        let template = category.template(self.platform);
        scene.matching = template.matching;
        scene.overrides = template.overrides;
        scene.updated_at_ms = now_ms;
        self.commit(scenes)
    }

    /// Put the scenes in the order of `ids`, which must be exactly the current ids.
    pub fn reorder(&mut self, ids: &[Uuid]) -> Result<(), SceneError> {
        let scenes = permute(&self.scenes, ids, |s| s.id).ok_or_else(|| SceneError::Invalid("新的顺序必须恰好包含现有的全部场景".into()))?;
        self.commit(scenes)
    }

    /// The system whose rules the list follows and whose default applications the built-in scenes
    /// get.
    pub fn platform(&self) -> Platform {
        self.platform
    }

    /// Put `scenes` in the place of the list, as they are (a backup's import, docs/dictation.md
    /// §4.6), the built-in categories it lacks appended at `now_ms` as at startup: checked like a
    /// stored file (every scene in its normalised form, the list within the rules) and written in
    /// one go. Refused whole, the file and the list unchanged.
    pub fn restore_list(&mut self, scenes: Vec<Scene>, now_ms: u64) -> Result<(), SceneError> {
        let mut scenes = scenes;
        let missing = missing_builtin(&scenes, self.platform);
        scenes.extend(missing.into_iter().map(|category| builtin_scene(category, self.platform, now_ms)));
        for scene in &scenes {
            let draft = SceneDraft::from(scene);
            if validate_scene_draft_with(&draft, scene.builtin.is_none() && scenes_need_apps(self.platform))? != draft {
                return Err(SceneError::Invalid(format!("场景「{}」不是规范形式", scene.name)));
            }
        }
        self.commit(scenes)
    }
}
