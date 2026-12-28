//! The keys that start each kind of take (docs/dictation.md §13.1, §39.4, §39.5): the check that no
//! two of them are the same, the keys this app recommends on the computer it runs on, and the ones an
//! install from before the translation and the assistant is given.

use serde::{Deserialize, Serialize};

use crate::dictation::activation::Activation;
use crate::hotkey::{Hotkey, SoloCombo, SoloKey};
use crate::settings::Settings;
use crate::{CoreError, Modifier};

/// One of the app's global chords, by the setting it is kept in.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum Chord {
    Dictation,
    Edit,
    CopyLast,
    Learn,
    Home,
    Translate,
    Ask,
    TranslateSelection,
}

impl Chord {
    /// Every chord, in the order a clash is looked for.
    const ALL: [Self; 8] = [Self::Dictation, Self::Edit, Self::CopyLast, Self::Learn, Self::Home, Self::Translate, Self::Ask, Self::TranslateSelection];

    /// Its setting, as an error names it.
    const fn field(self) -> &'static str {
        match self {
            Self::Dictation => "hotkey",
            Self::Edit => "edit_hotkey",
            Self::CopyLast => "copy_last_hotkey",
            Self::Learn => "learn_hotkey",
            Self::Home => "home_hotkey",
            Self::Translate => "translate_hotkey",
            Self::Ask => "ask_hotkey",
            Self::TranslateSelection => "translate_selection_hotkey",
        }
    }

    /// What it is, as an error names it.
    const fn name(self) -> &'static str {
        match self {
            Self::Dictation => "听写快捷键",
            Self::Edit => "「语音编辑」的快捷键",
            Self::CopyLast => "「复制上一条结果」的快捷键",
            Self::Learn => "「从选中文字学习」的快捷键",
            Self::Home => "「家居」的快捷键",
            Self::Translate => "「翻译」的快捷键",
            Self::Ask => "「AI 助手」的快捷键",
            Self::TranslateSelection => "「翻译选中文字」的快捷键",
        }
    }

    /// The chord as it is set, if one is.
    fn of(self, settings: &Settings) -> Option<&str> {
        match self {
            Self::Dictation => Some(&settings.hotkey),
            Self::Edit => settings.edit_hotkey.as_deref(),
            Self::CopyLast => settings.copy_last_hotkey.as_deref(),
            Self::Learn => settings.learn_hotkey.as_deref(),
            Self::Home => settings.home_hotkey.as_deref(),
            Self::Translate => settings.translate_hotkey.as_deref(),
            Self::Ask => settings.ask_hotkey.as_deref(),
            Self::TranslateSelection => settings.translate_selection_hotkey.as_deref(),
        }
    }
}

/// `text` as the chord `owner` would hold: parsed, in its display form, and no other chord of
/// `settings`.
pub(crate) fn checked_chord(settings: &Settings, owner: Chord, text: &str) -> Result<String, CoreError> {
    let chord = Hotkey::parse(text)?.display();
    match Chord::ALL.into_iter().find(|other| *other != owner && other.of(settings).is_some_and(|set| Hotkey::same_chord(&chord, set))) {
        Some(other) => Err(CoreError::Invalid(format!("{}: {chord} 已用作{}", owner.field(), other.name()))),
        None => Ok(chord),
    }
}

/// The keys of the translation, of the assistant and of the translation of a selection, set together
/// (`SetModeKeys`): the second key pressed while the lone key is held, and a chord of their own.
/// `None` assigns none.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ModeKeys {
    /// The second key that makes a take a translation.
    #[serde(default)]
    pub translate_combo: Option<SoloCombo>,
    /// The second key that makes a take one for the assistant.
    #[serde(default)]
    pub ask_combo: Option<SoloCombo>,
    /// The second key that translates the selected text instead (docs/dictation.md §39.11).
    #[serde(default)]
    pub translate_selection_combo: Option<SoloCombo>,
    /// The translation's own chord.
    #[serde(default)]
    pub translate_hotkey: Option<String>,
    /// The assistant's own chord.
    #[serde(default)]
    pub ask_hotkey: Option<String>,
    /// The chord that translates the selected text.
    #[serde(default)]
    pub translate_selection_hotkey: Option<String>,
}

impl ModeKeys {
    /// The keys as `settings` hold them.
    pub fn of(settings: &Settings) -> Self {
        Self {
            translate_combo: settings.translate_combo,
            ask_combo: settings.ask_combo,
            translate_selection_combo: settings.translate_selection_combo,
            translate_hotkey: settings.translate_hotkey.clone(),
            ask_hotkey: settings.ask_hotkey.clone(),
            translate_selection_hotkey: settings.translate_selection_hotkey.clone(),
        }
    }

    /// No key at all.
    fn is_empty(&self) -> bool {
        *self == Self::default()
    }

    /// `settings` with these keys: the second keys differ, none is the lone key itself, and
    /// each chord is no other chord of the app. Checked as a whole, so a clash changes nothing.
    pub(crate) fn put_into(self, settings: &Settings) -> Result<Settings, CoreError> {
        let mut next = Settings {
            translate_combo: self.translate_combo,
            ask_combo: self.ask_combo,
            translate_selection_combo: self.translate_selection_combo,
            translate_hotkey: self.translate_hotkey,
            ask_hotkey: self.ask_hotkey,
            translate_selection_hotkey: self.translate_selection_hotkey,
            ..settings.clone()
        };
        check_combos(&next, "ask_combo")?;
        let checked = |settings: &Settings, owner: Chord| owner.of(settings).map(|text| checked_chord(settings, owner, text)).transpose();
        next.translate_hotkey = checked(&next, Chord::Translate)?;
        next.ask_hotkey = checked(&next, Chord::Ask)?;
        next.translate_selection_hotkey = checked(&next, Chord::TranslateSelection)?;
        Ok(next)
    }
}

/// The second keys of `settings` work with its lone key: they differ from each other (`field`
/// names the setting being changed), and none is the lone key itself, which cannot join itself.
pub(crate) fn check_combos(settings: &Settings, field: &str) -> Result<(), CoreError> {
    let combos = [(settings.translate_combo, "翻译"), (settings.ask_combo, "AI 助手"), (settings.translate_selection_combo, "翻译选中文字")];
    for (at, (combo, name)) in combos.iter().enumerate() {
        if let Some((_, other)) = combos[at + 1..].iter().find(|(other, _)| combo.is_some() && other == combo) {
            return Err(CoreError::Invalid(format!("{field}: 「{name}」和「{other}」不能使用同一个第二键")));
        }
    }
    for (combo, name) in combos {
        if combo.and_then(SoloCombo::solo_key).is_some_and(|key| Some(key) == settings.solo_key) {
            return Err(CoreError::Invalid(format!("{field}: 「{name}」的第二键与主键相同")));
        }
    }
    Ok(())
}

/// The modifier a lone key or a second key is, if it is one: what a program sees held while the
/// key is down.
pub(crate) const fn solo_modifier(key: SoloKey) -> Option<Modifier> {
    match key {
        SoloKey::RightCtrl => Some(Modifier::Ctrl),
        SoloKey::RightAlt => Some(Modifier::Alt),
        SoloKey::RightShift => Some(Modifier::Shift),
        SoloKey::RightMeta => Some(Modifier::Meta),
        SoloKey::Fn | SoloKey::MouseMiddle | SoloKey::MouseBack | SoloKey::MouseForward => None,
    }
}

/// See [`solo_modifier`].
pub(crate) const fn combo_modifier(key: SoloCombo) -> Option<Modifier> {
    match key {
        SoloCombo::LeftShift | SoloCombo::RightShift => Some(Modifier::Shift),
        SoloCombo::RightCtrl => Some(Modifier::Ctrl),
        SoloCombo::Space | SoloCombo::Comma | SoloCombo::Period | SoloCombo::Slash => None,
    }
}

/// The desktop the app runs on, as far as its keys are concerned.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum KeyHost {
    /// Windows.
    Windows,
    /// macOS.
    Macos,
    /// Linux with an X server.
    X11,
    /// Linux with Wayland alone: no program sees the keyboard; the compositor's shortcuts run the
    /// app's command line (`--toggle`, `--translate-toggle`, `--ask-toggle`).
    Wayland,
}

/// What the shell says about this computer's keyboard ([`crate::CoreConfig::host_keys`]); the
/// recommended keys follow it.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct HostKeys {
    /// The desktop.
    pub host: KeyHost,
    /// A second key can join the lone key here ([`crate::ui::HotkeyCapabilities::solo_combos`]).
    pub solo_combos: bool,
    /// A keyboard layout of the user's types characters with the right Alt key (AltGr), so that key
    /// is no lone key.
    pub altgr: bool,
}

/// The assistant's second key next to the lone key `solo` (docs/dictation.md §39.5). `/` is right
/// beside the keys on the right, and no system has a shortcut on it with Alt or Option; the few
/// applications that do (a menu search, a word completion) have it on the left Alt as well, which is
/// no lone key. The space bar opens a launcher with Option on many Macs and the window menu with Alt
/// on Windows.
/// With Ctrl or Shift it is the other way round: Ctrl + / comments a line out in editors, and
/// Shift + / is the question mark.
const fn recommended_ask_combo(solo: SoloKey) -> SoloCombo {
    match solo {
        SoloKey::RightCtrl | SoloKey::RightShift => SoloCombo::Space,
        SoloKey::RightAlt | SoloKey::RightMeta | SoloKey::Fn | SoloKey::MouseMiddle | SoloKey::MouseBack | SoloKey::MouseForward => SoloCombo::Slash,
    }
}

/// The second key that translates the selected text next to the lone key `solo` (docs/dictation.md
/// §39.11): the full stop, beside the assistant's `/`. With Ctrl it is an editor's quick fix, and with
/// Shift it types: there it is the Shift or the Ctrl key that `translate`, the translation's second
/// key, leaves free.
fn recommended_selection_combo(solo: SoloKey, translate: Option<SoloCombo>) -> SoloCombo {
    match solo {
        SoloKey::RightCtrl if translate == Some(SoloCombo::LeftShift) => SoloCombo::RightShift,
        SoloKey::RightCtrl => SoloCombo::LeftShift,
        SoloKey::RightShift => SoloCombo::RightCtrl,
        SoloKey::RightAlt | SoloKey::RightMeta | SoloKey::Fn | SoloKey::MouseMiddle | SoloKey::MouseBack | SoloKey::MouseForward => SoloCombo::Period,
    }
}

/// `settings` with the lone key `next`: the second keys of the assistant and of the translation of a
/// selection are the ones recommended next to it where they were the ones recommended so far, unless
/// another function has that key.
pub(crate) fn with_solo_key(settings: &Settings, next: Option<SoloKey>) -> Settings {
    let mut changed = Settings { solo_key: next, ..settings.clone() };
    let Some((solo, next)) = settings.solo_key.zip(next) else { return changed };
    let translate = settings.translate_combo;
    let ask = Some(recommended_ask_combo(next));
    if settings.ask_combo == Some(recommended_ask_combo(solo)) && translate != ask {
        changed.ask_combo = ask;
    }
    let selection = Some(recommended_selection_combo(next, translate));
    if settings.translate_selection_combo == Some(recommended_selection_combo(solo, translate)) && translate != selection && changed.ask_combo != selection {
        changed.translate_selection_combo = selection;
    }
    changed
}

/// The second keys next to `solo`; a key cannot join itself.
fn recommended_combos(solo: SoloKey) -> ModeKeys {
    let translate = Some(if solo == SoloKey::RightShift { SoloCombo::LeftShift } else { SoloCombo::RightShift });
    ModeKeys {
        translate_combo: translate,
        ask_combo: Some(recommended_ask_combo(solo)),
        translate_selection_combo: Some(recommended_selection_combo(solo, translate)),
        ..ModeKeys::default()
    }
}

/// The chord of the translation where no second key can join the lone key.
pub const RECOMMENDED_TRANSLATE_HOTKEY: &str = "Ctrl+Alt+Y";
/// The chord of the assistant there.
pub const RECOMMENDED_ASK_HOTKEY: &str = "Ctrl+Alt+Q";
/// The chord that translates the selected text there.
pub const RECOMMENDED_TRANSLATE_SELECTION_HOTKEY: &str = "Ctrl+Alt+U";

/// The keys a new install starts with, and `ApplyRecommendedKeys` puts back (docs/dictation.md
/// §39.5): press once to start and again to stop, one lone key for every kind of take.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RecommendedKeys {
    /// How a key drives a take.
    pub activation: Activation,
    /// The lone key.
    pub solo_key: Option<SoloKey>,
    /// The keys of the translation, of the assistant and of the translation of a selection.
    pub modes: ModeKeys,
}

impl RecommendedKeys {
    /// The keys for `host`.
    pub fn for_host(host: HostKeys) -> Self {
        let solo_key = match host.host {
            KeyHost::Wayland => None,
            // Option on macOS always types nothing on its own.
            KeyHost::Macos => Some(SoloKey::RightAlt),
            KeyHost::Windows | KeyHost::X11 => Some(if host.altgr { SoloKey::RightCtrl } else { SoloKey::RightAlt }),
        };
        let modes = match solo_key {
            None => ModeKeys::default(),
            Some(solo) if host.solo_combos => recommended_combos(solo),
            Some(_) => ModeKeys {
                translate_hotkey: Some(RECOMMENDED_TRANSLATE_HOTKEY.to_owned()),
                ask_hotkey: Some(RECOMMENDED_ASK_HOTKEY.to_owned()),
                translate_selection_hotkey: Some(RECOMMENDED_TRANSLATE_SELECTION_HOTKEY.to_owned()),
                ..ModeKeys::default()
            },
        };
        Self { activation: Activation::Toggle, solo_key, modes }
    }

    /// `settings` hold these keys already.
    pub fn in_force(&self, settings: &Settings) -> bool {
        settings.activation == self.activation && settings.solo_key == self.solo_key && ModeKeys::of(settings) == self.modes
    }

    /// `settings` with these keys, every other setting as it was. A chord another function of the
    /// app uses is refused, and nothing changes. The translation and the assistant count as given
    /// their keys ([`Settings::mode_keys_given`]) where there are any for them.
    pub(crate) fn put_into(&self, settings: &Settings) -> Result<Settings, CoreError> {
        let mode_keys_given = settings.mode_keys_given || !self.modes.is_empty();
        let next = Settings { activation: self.activation, solo_key: self.solo_key, mode_keys_given, ..settings.clone() };
        self.modes.clone().put_into(&next)
    }
}

/// `settings` of an install from before the translation and the assistant, with the keys of a new one
/// (docs/dictation.md §39.5): the lone key recommended for `host`, unless the user has one, the keys
/// that start them with it, and one press to start a take and one to end it where the key was
/// held, the default of the earlier versions. `HoldOrToggle` was chosen, and a press starts and ends
/// a take there as well; it stays, and so does every chord. `None` where there is nothing to give:
/// they had keys before ([`Settings::mode_keys_given`]), one of theirs is set, or no key would work
/// here.
pub(crate) fn keys_for_existing(settings: &Settings, host: HostKeys) -> Option<Settings> {
    let recommended = RecommendedKeys::for_host(host);
    if settings.mode_keys_given || !ModeKeys::of(settings).is_empty() || recommended.modes.is_empty() {
        return None;
    }
    let solo_key = settings.solo_key.or(recommended.solo_key);
    let modes = if let Some(solo) = solo_key.filter(|_| host.solo_combos) {
        recommended_combos(solo)
    } else {
        let free = |owner: Chord, chord: Option<String>| checked_chord(settings, owner, &chord?).ok();
        ModeKeys {
            translate_hotkey: free(Chord::Translate, recommended.modes.translate_hotkey),
            ask_hotkey: free(Chord::Ask, recommended.modes.ask_hotkey),
            translate_selection_hotkey: free(Chord::TranslateSelection, recommended.modes.translate_selection_hotkey),
            ..ModeKeys::default()
        }
    };
    let activation = if settings.activation == Activation::Hold { recommended.activation } else { settings.activation };
    if modes.is_empty() && solo_key == settings.solo_key && activation == settings.activation {
        return None;
    }
    modes.put_into(&Settings { activation, solo_key, mode_keys_given: true, keys_notice: true, ..settings.clone() }).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    const WINDOWS: HostKeys = HostKeys { host: KeyHost::Windows, solo_combos: true, altgr: false };

    fn modes(translate: Option<SoloCombo>, ask: Option<SoloCombo>, translate_hotkey: Option<&str>, ask_hotkey: Option<&str>) -> ModeKeys {
        ModeKeys {
            translate_combo: translate,
            ask_combo: ask,
            translate_hotkey: translate_hotkey.map(str::to_owned),
            ask_hotkey: ask_hotkey.map(str::to_owned),
            ..ModeKeys::default()
        }
    }

    #[test]
    fn the_recommended_keys_follow_the_computer() {
        let combos = |ask, selection| ModeKeys { translate_selection_combo: Some(selection), ..modes(Some(SoloCombo::RightShift), Some(ask), None, None) };
        let chords = ModeKeys { translate_selection_hotkey: Some("Ctrl+Alt+U".into()), ..modes(None, None, Some("Ctrl+Alt+Y"), Some("Ctrl+Alt+Q")) };
        let table = [
            (WINDOWS, Some(SoloKey::RightAlt), combos(SoloCombo::Slash, SoloCombo::Period)),
            (HostKeys { altgr: true, ..WINDOWS }, Some(SoloKey::RightCtrl), combos(SoloCombo::Space, SoloCombo::LeftShift)),
            (HostKeys { host: KeyHost::Macos, ..WINDOWS }, Some(SoloKey::RightAlt), combos(SoloCombo::Slash, SoloCombo::Period)),
            (HostKeys { host: KeyHost::X11, solo_combos: false, altgr: false }, Some(SoloKey::RightAlt), chords.clone()),
            (HostKeys { host: KeyHost::X11, solo_combos: false, altgr: true }, Some(SoloKey::RightCtrl), chords),
            (HostKeys { host: KeyHost::Wayland, solo_combos: false, altgr: false }, None, ModeKeys::default()),
        ];
        for (host, solo_key, modes) in table {
            let keys = RecommendedKeys::for_host(host);
            assert_eq!(keys, RecommendedKeys { activation: Activation::Toggle, solo_key, modes }, "{host:?}");
            assert!(!keys.in_force(&Settings::default()), "{host:?}: an older install keeps what it has");
            let set = keys.put_into(&Settings::default()).unwrap();
            assert!(keys.in_force(&set), "{host:?}");
            assert_eq!(set.mode_keys_given, keys.modes != ModeKeys::default(), "{host:?}: given where there are any");
            let untouched = Settings { activation: Activation::Hold, solo_key: None, mode_keys_given: false, ..ModeKeys::default().put_into(&set).unwrap() };
            assert_eq!(untouched, Settings::default(), "{host:?}: nothing but the keys changed, both chords of a new install among what stayed");
        }
    }

    #[test]
    fn the_mode_keys_are_checked_as_a_whole() {
        let settings = Settings { solo_key: Some(SoloKey::RightCtrl), learn_hotkey: Some("Ctrl+Alt+L".into()), ..Settings::default() };
        let refused = |keys: ModeKeys| keys.put_into(&settings).unwrap_err().to_string();
        assert_eq!(refused(modes(Some(SoloCombo::Space), Some(SoloCombo::Space), None, None)), "ask_combo: 「翻译」和「AI 助手」不能使用同一个第二键");
        assert_eq!(refused(modes(Some(SoloCombo::RightCtrl), None, None, None)), "ask_combo: 「翻译」的第二键与主键相同");
        assert_eq!(refused(modes(None, Some(SoloCombo::RightCtrl), None, None)), "ask_combo: 「AI 助手」的第二键与主键相同");
        assert_eq!(refused(modes(None, None, Some("alt+ctrl+space"), None)), "translate_hotkey: Ctrl+Alt+Space 已用作听写快捷键");
        assert_eq!(refused(modes(None, None, None, Some("Ctrl+Alt+E"))), "ask_hotkey: Ctrl+Alt+E 已用作「语音编辑」的快捷键");
        assert_eq!(refused(modes(None, None, Some("Ctrl+Alt+L"), None)), "translate_hotkey: Ctrl+Alt+L 已用作「从选中文字学习」的快捷键");
        assert_eq!(refused(modes(None, None, Some("Ctrl+Alt+Y"), Some("alt+ctrl+y"))), "translate_hotkey: Ctrl+Alt+Y 已用作「AI 助手」的快捷键");
        assert!(refused(modes(None, None, Some("Y"), None)).contains("修饰键"));
        let selection = |combo| ModeKeys { translate_selection_combo: Some(combo), ..modes(Some(SoloCombo::LeftShift), Some(SoloCombo::Slash), None, None) };
        assert_eq!(refused(selection(SoloCombo::LeftShift)), "ask_combo: 「翻译」和「翻译选中文字」不能使用同一个第二键");
        assert_eq!(refused(selection(SoloCombo::Slash)), "ask_combo: 「AI 助手」和「翻译选中文字」不能使用同一个第二键");
        assert_eq!(refused(selection(SoloCombo::RightCtrl)), "ask_combo: 「翻译选中文字」的第二键与主键相同");
        let set = modes(Some(SoloCombo::LeftShift), Some(SoloCombo::Slash), Some("alt+ctrl+y"), Some("Ctrl+Alt+Q")).put_into(&settings).unwrap();
        assert_eq!(ModeKeys::of(&set), modes(Some(SoloCombo::LeftShift), Some(SoloCombo::Slash), Some("Ctrl+Alt+Y"), Some("Ctrl+Alt+Q")));
        assert_eq!(set.learn_hotkey, settings.learn_hotkey);
    }

    #[test]
    fn a_chord_is_refused_for_every_function_that_has_it() {
        let settings = Settings {
            copy_last_hotkey: Some("Ctrl+Alt+C".into()),
            learn_hotkey: Some("Ctrl+Alt+L".into()),
            home_hotkey: Some("Ctrl+Alt+H".into()),
            translate_hotkey: Some("Ctrl+Alt+Y".into()),
            ask_hotkey: Some("Ctrl+Alt+Q".into()),
            translate_selection_hotkey: Some("Ctrl+Alt+U".into()),
            ..Settings::default()
        };
        for owner in Chord::ALL {
            for other in Chord::ALL {
                let chord = other.of(&settings).unwrap();
                let checked = checked_chord(&settings, owner, chord);
                if owner == other {
                    assert_eq!(checked.unwrap(), chord, "its own chord again");
                } else {
                    assert_eq!(checked.unwrap_err().to_string(), format!("{}: {chord} 已用作{}", owner.field(), other.name()));
                }
            }
        }
    }

    #[test]
    fn a_modifier_among_the_keys_is_known() {
        assert_eq!(solo_modifier(SoloKey::RightAlt), Some(Modifier::Alt));
        assert_eq!(solo_modifier(SoloKey::RightMeta), Some(Modifier::Meta));
        assert_eq!((solo_modifier(SoloKey::RightCtrl), solo_modifier(SoloKey::RightShift)), (Some(Modifier::Ctrl), Some(Modifier::Shift)));
        assert_eq!((solo_modifier(SoloKey::Fn), solo_modifier(SoloKey::MouseBack)), (None, None));
        assert_eq!(SoloCombo::ALL.map(combo_modifier), [None, Some(Modifier::Shift), Some(Modifier::Shift), Some(Modifier::Ctrl), None, None, None]);
    }
}
