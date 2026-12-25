//! Persisted interface choices and native text generated from the same dictionaries as the webviews.
//! Run `pnpm locales:sync` when changing language metadata, built-in names or native strings.
use serde::{Deserialize, Serialize};

type Text = &'static str;
type Pair = (Text, Text);

pub(crate) struct Native {
    tag: Text,
    aliases: &'static [Text],
    windows: &'static [u16],
    primary: Option<u16>,
    mac: Text,
    guide: Text,
    pub open: Text,
    pub copy_last: Text,
    pub settings: Text,
    pub check_update: Text,
    pub feedback: Text,
    pub quit: Text,
    pub polish: Text,
    pub polish_toggle: Text,
    pub listening: Text,
    pub processing: Text,
    pub mac_keychain: Pair,
    pub windows_keychain: Pair,
    pub linux_keychain: Pair,
    presets: &'static [Pair],
    scenes: &'static [Pair],
}

// System is a user preference, never a translation table. Both enums come from one
// list, retaining Copy, strict wire decoding and exhaustive matching.
macro_rules! languages {
    ($($(#[$attr:meta])* $name:ident, $setting:literal, $fallback:ident, $data:expr,)+) => {
        /// The interface language setting, as sent through IPC.
        #[derive(Clone, Copy, PartialEq, Eq, Debug, Default, Serialize, Deserialize)]
        pub enum Locale {
            /// Follow the device's display language.
            #[default]
            #[serde(rename = "system")]
            System,
            $(#[doc = $setting] #[serde(rename = $setting)] $name,)+
        }
        /// A resolved language with a dictionary and native strings.
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Default)]
        pub enum Language {
            $(#[doc = $setting] $(#[$attr])* $name,)+
        }
        impl Locale {
            /// Choices in the order presented by the app.
            pub const ALL: &'static [Self] = &[Self::System, $(Self::$name,)+];
            /// Stable settings and IPC spelling.
            pub const fn setting(self) -> &'static str {
                match self { Self::System => "system", $(Self::$name => $setting,)+ }
            }
            /// A supported setting, or none for a newer client's preference.
            pub fn from_setting(value: &str) -> Option<Self> {
                Self::ALL.iter().copied().find(|l| l.setting() == value)
            }
            /// A choice understood by clients predating the language catalog.
            pub const fn legacy(self) -> Self {
                match self { Self::System => Self::System, $(Self::$name => Self::$fallback,)+ }
            }
            /// An explicit choice needs no OS lookup.
            pub const fn explicit(self) -> Option<Language> {
                match self { Self::System => None, $(Self::$name => Some(Language::$name),)+ }
            }
        }
        impl Language {
            /// All languages with translations.
            pub const ALL: &'static [Self] = &[$(Self::$name,)+];
            pub(crate) const fn native(self) -> &'static Native {
                match self { $(Self::$name => &$data,)+ }
            }
        }
    }
}

include!("locale_data.rs");

impl Language {
    /// Public dictionary tag.
    pub const fn tag(self) -> &'static str {
        self.native().tag
    }

    /// Name used for the bundled macOS language directory.
    pub const fn mac_resource(self) -> &'static str {
        self.native().mac
    }

    /// Documentation language when this interface language opens a guide.
    pub const fn guide(self) -> &'static str {
        self.native().guide
    }

    /// A tag already resolved by the interface.
    pub fn from_tag(tag: &str) -> Option<Self> {
        Self::ALL.iter().copied().find(|l| l.tag() == tag)
    }

    /// Match the full Windows language ID before its primary language.
    pub fn for_windows_language_id(id: u16) -> Self {
        let mut all = Self::ALL.iter().copied();
        all.clone().find(|l| l.native().windows.contains(&id)).or_else(|| all.find(|l| l.native().primary == Some(id & 0x3ff))).unwrap_or(Self::En)
    }

    /// Prefer a script or region match over a base language. Ignore POSIX suffixes
    /// and private-use extensions, like the UI's resolveLocale.
    pub fn for_language(language: &str) -> Self {
        let normalized = language.trim().replace('_', "-");
        let mut tag = normalized.split(['.', '@']).next().unwrap_or_default();
        loop {
            if let Some(found) =
                Self::ALL.iter().copied().find(|l| l.tag().eq_ignore_ascii_case(tag) || l.native().aliases.iter().any(|alias| alias.eq_ignore_ascii_case(tag)))
            {
                return found;
            }
            let Some((parent, _)) = tag.rsplit_once('-') else { return Self::En };
            tag = parent;
        }
    }

    /// A built-in preset's translated name by wire id.
    pub fn preset_name(self, id: &str) -> Option<&'static str> {
        self.native().presets.iter().find(|(key, _)| *key == id).map(|(_, value)| *value)
    }

    /// A built-in scene's translated name by wire id.
    pub fn scene_name(self, id: &str) -> Option<&'static str> {
        self.native().scenes.iter().find(|(key, _)| *key == id).map(|(_, value)| *value)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_language_has_a_stable_setting_and_resolves_its_own_aliases() {
        for &locale in Locale::ALL {
            assert_eq!(Locale::from_setting(locale.setting()), Some(locale));
            assert_eq!(serde_json::to_value(locale).unwrap(), locale.setting());
            assert_eq!(locale.legacy().legacy(), locale.legacy());
            let Some(lang) = locale.explicit() else { continue };
            assert_eq!(Language::from_tag(lang.tag()), Some(lang));
            assert_eq!(Language::for_language(lang.tag()), lang);
            for alias in lang.native().aliases {
                assert_eq!(Language::for_language(alias), lang);
            }
            for &id in lang.native().windows {
                assert_eq!(Language::for_windows_language_id(id), lang);
            }
        }
    }
}
