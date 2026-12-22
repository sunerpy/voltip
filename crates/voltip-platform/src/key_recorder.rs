//! The recorder behind 设置's shortcuts (docs/dictation.md §39.9): what the user pressed while it
//! listened, told apart as a lone key, a lone key with a second key, or a chord. The shell's input
//! hook feeds it, because the settings page alone hears neither the mouse's side buttons nor Fn,
//! and Windows opens the window's menu on Alt + Space before a page sees the space.
//!
//! A table per platform turns a code into a [`RecordKey`]; [`KeyRecorder`] is a pure state machine,
//! both tested on every host.

use serde::{Deserialize, Serialize};

use crate::held_key::{macos_chord_key, windows_chord_key, x11_chord_key};
use crate::solo_key::{
    SoloCombo, SoloKey, WindowsButton, macos_button, macos_combo, macos_modifier, windows_button, windows_combo_vk, windows_vk, x11_button, x11_combo_keycode,
    x11_keycode,
};

/// What the recorder heard (`HotkeyStatus.captured`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum CapturedKeys {
    /// One right-hand modifier, Fn or a mouse button, pressed on its own.
    Solo {
        /// The key (`Settings.solo_key`).
        key: SoloKey,
    },
    /// A second key pressed while such a key was held.
    SoloCombo {
        /// The key that was held.
        key: SoloKey,
        /// The key that joined it (`Settings.translate_combo`, `Settings.ask_combo`).
        combo: SoloCombo,
    },
    /// Modifiers and one other key.
    Chord {
        /// The chord as the settings hold it (`Ctrl+Alt+Y`).
        hotkey: String,
    },
}

/// A modifier of a chord, left or right, in the order a chord's text names them.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum ChordModifier {
    Ctrl,
    Alt,
    Shift,
    Meta,
}

impl ChordModifier {
    const fn label(self) -> &'static str {
        match self {
            Self::Ctrl => "Ctrl",
            Self::Alt => "Alt",
            Self::Shift => "Shift",
            Self::Meta => "Meta",
        }
    }

    const fn of(key: SoloKey) -> Option<Self> {
        match key {
            SoloKey::RightCtrl => Some(Self::Ctrl),
            SoloKey::RightAlt => Some(Self::Alt),
            SoloKey::RightShift => Some(Self::Shift),
            SoloKey::RightMeta => Some(Self::Meta),
            SoloKey::Fn | SoloKey::MouseMiddle | SoloKey::MouseBack | SoloKey::MouseForward => None,
        }
    }
}

/// One physical key or button, as the recorder sees it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RecordKey {
    /// The platform's code; a mouse button's is apart from every key's.
    code: u32,
    modifier: Option<ChordModifier>,
    solo: Option<SoloKey>,
    combo: Option<SoloCombo>,
    /// The key's name in a chord's text.
    name: Option<String>,
}

/// Where the mouse buttons' codes start.
const BUTTONS: u32 = 0x1_0000;

impl RecordKey {
    /// The key behind a Windows virtual-key code of a low-level hook.
    pub fn windows(vk: u16) -> Self {
        let left = match vk {
            0xA2 => Some(ChordModifier::Ctrl),
            0xA4 => Some(ChordModifier::Alt),
            0xA0 => Some(ChordModifier::Shift),
            0x5B => Some(ChordModifier::Meta),
            _ => None,
        };
        Self::key(vk.into(), left, |key| windows_vk(key) == Some(vk), |combo| windows_combo_vk(combo) == vk, windows_chord_key(vk))
    }

    /// The key behind a macOS `kVK_*` code.
    pub fn macos(code: u16) -> Self {
        let left = MACOS_LEFT.iter().find(|(c, ..)| *c == code).map(|(_, modifier, _)| *modifier);
        Self::key(code.into(), left, |key| macos_modifier(key).is_some_and(|(c, _)| c == code), |combo| macos_combo(combo).0 == code, macos_chord_key(code))
    }

    /// The key behind an X11 keycode, whose row of the server's keyboard mapping is `keysyms`.
    pub fn x11(keycode: u8, keysyms: &[u32]) -> Self {
        let left = match keycode {
            37 => Some(ChordModifier::Ctrl),
            64 => Some(ChordModifier::Alt),
            50 => Some(ChordModifier::Shift),
            133 => Some(ChordModifier::Meta),
            _ => None,
        };
        Self::key(keycode.into(), left, |key| x11_keycode(key) == Some(keycode), |combo| x11_combo_keycode(combo) == keycode, x11_chord_key(keysyms))
    }

    /// A mouse button that can be the lone key; `None` for the others (a click never records).
    fn button(number: u32, is: impl Fn(SoloKey) -> bool) -> Option<Self> {
        let solo = SoloKey::ALL.into_iter().find(|key| is(*key))?;
        Some(Self { code: BUTTONS + number, modifier: None, solo: Some(solo), combo: None, name: None })
    }

    /// The button a Windows low-level mouse hook named.
    pub fn windows_button(button: WindowsButton) -> Option<Self> {
        Self::button(button as u32, |key| windows_button(key) == Some(button))
    }

    /// The button behind a macOS `kCGMouseEventButtonNumber`.
    pub fn macos_button(number: i64) -> Option<Self> {
        Self::button(u32::try_from(number).ok()?, |key| macos_button(key) == Some(number))
    }

    /// The button behind an X11 button number.
    pub fn x11_button(number: u8) -> Option<Self> {
        Self::button(number.into(), |key| x11_button(key) == Some(number))
    }

    fn key(code: u32, left: Option<ChordModifier>, solo: impl Fn(SoloKey) -> bool, combo: impl Fn(SoloCombo) -> bool, name: Option<String>) -> Self {
        let solo = SoloKey::ALL.into_iter().find(|key| solo(*key));
        Self { code, modifier: left.or_else(|| solo.and_then(ChordModifier::of)), solo, combo: SoloCombo::ALL.into_iter().find(|c| combo(*c)), name }
    }
}

/// The left-hand modifiers of a Mac keyboard: `kVK_*`, and the device-dependent flag
/// (`NX_DEVICEL*KEYMASK`) that is set while one is down.
const MACOS_LEFT: [(u16, ChordModifier, u64); 4] =
    [(0x3B, ChordModifier::Ctrl, 0x01), (0x3A, ChordModifier::Alt, 0x20), (0x38, ChordModifier::Shift, 0x02), (0x37, ChordModifier::Meta, 0x08)];

/// The device-dependent flag of a macOS modifier's keycode, which says whether a `flagsChanged`
/// event for it is a press or a release; `None` for a key that is no modifier (Caps Lock).
pub fn macos_modifier_flag(code: u16) -> Option<u64> {
    MACOS_LEFT
        .iter()
        .find(|(c, ..)| *c == code)
        .map(|(_, _, flag)| *flag)
        .or_else(|| SoloKey::ALL.into_iter().filter_map(macos_modifier).find(|(c, _)| *c == code).map(|(_, flag)| flag))
}

/// What one event means to the recorder.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Recorded {
    /// The keys the user pressed and now lets go of, if they are ones the settings can hold.
    pub captured: Option<CapturedKeys>,
    /// Keep the event from every application, the settings page included: a mouse button that would
    /// navigate, a second key that would type or open the window's menu.
    pub swallow: bool,
    /// A right-hand modifier went down on its own: Windows wants its mask key now
    /// ([`crate::solo_key::WINDOWS_MASK_VK`]).
    pub lone_modifier: bool,
}

/// Raw key events → [`CapturedKeys`]: every key held together counts, and the first one let go says
/// the user is done. The next set starts once everything is up, so a set that means nothing is
/// followed by another try.
#[derive(Clone, Debug, Default)]
pub struct KeyRecorder {
    /// The second keys this session can keep from the application in front.
    combos: Vec<SoloCombo>,
    /// The keys that are down, and whether their events are kept.
    down: Vec<(u32, bool)>,
    /// The keys pressed since everything was up, in order.
    pressed: Vec<RecordKey>,
    /// The first of them went up: they have been judged.
    judged: bool,
}

impl KeyRecorder {
    /// A recorder that knows `combos` as second keys.
    pub fn new(combos: &[SoloCombo]) -> Self {
        Self { combos: combos.to_vec(), ..Self::default() }
    }

    /// `key` went down (auto-repeat included).
    pub fn down(&mut self, key: RecordKey) -> Recorded {
        if let Some((_, kept)) = self.down.iter().find(|(code, _)| *code == key.code) {
            return Recorded { swallow: *kept, ..Recorded::default() };
        }
        let mouse = key.solo.is_some_and(SoloKey::is_mouse);
        let kept = mouse || (!self.judged && key.combo.is_some_and(|combo| !combo.is_modifier() && self.joins(combo)));
        let lone_modifier = self.down.is_empty() && key.solo.is_some() && !mouse;
        self.down.push((key.code, kept));
        if !self.judged {
            self.pressed.push(key);
        }
        Recorded { captured: None, swallow: kept, lone_modifier }
    }

    /// `key` went up.
    pub fn up(&mut self, key: &RecordKey) -> Recorded {
        let Some(at) = self.down.iter().position(|(code, _)| *code == key.code) else { return Recorded::default() };
        let (_, kept) = self.down.remove(at);
        let captured = if self.judged { None } else { self.judge() };
        self.judged = !self.down.is_empty();
        if !self.judged {
            self.pressed.clear();
        }
        Recorded { captured, swallow: kept, lone_modifier: false }
    }

    /// Whether `combo` pressed now is a second key: only the lone key is down.
    fn joins(&self, combo: SoloCombo) -> bool {
        matches!(self.pressed.as_slice(), [RecordKey { solo: Some(solo), .. }] if self.combos.contains(&combo) && combo.solo_key() != Some(*solo))
    }

    fn judge(&self) -> Option<CapturedKeys> {
        match self.pressed.as_slice() {
            [RecordKey { solo: Some(key), .. }] => return Some(CapturedKeys::Solo { key: *key }),
            [RecordKey { solo: Some(key), .. }, RecordKey { combo: Some(combo), .. }] if self.combos.contains(combo) && combo.solo_key() != Some(*key) => {
                return Some(CapturedKeys::SoloCombo { key: *key, combo: *combo });
            }
            _ => {}
        }
        let mut modifiers: Vec<ChordModifier> = self.pressed.iter().filter_map(|key| key.modifier).collect();
        modifiers.sort_unstable();
        modifiers.dedup();
        // Fn only picks another key on a Mac's keyboard (Fn + F5): it is part of no chord.
        let mut keys = self.pressed.iter().filter(|key| key.modifier.is_none() && key.solo != Some(SoloKey::Fn));
        // Esc leaves the recorder; it is never recorded.
        let name = keys.next()?.name.as_deref().filter(|name| *name != "Escape")?;
        if modifiers.is_empty() || keys.next().is_some() {
            return None;
        }
        let mut parts: Vec<&str> = modifiers.into_iter().map(ChordModifier::label).collect();
        parts.push(name);
        let hotkey = parts.join("+");
        Some(CapturedKeys::Chord { hotkey })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const L_CTRL: u16 = 0xA2;
    const L_ALT: u16 = 0xA4;
    const R_ALT: u16 = 0xA5;
    const R_CTRL: u16 = 0xA3;
    const R_SHIFT: u16 = 0xA1;
    const SPACE: u16 = 0x20;
    const ESC: u16 = 0x1B;

    enum E {
        D(u16),
        U(u16),
    }
    use E::{D, U};

    /// The events through one Windows recorder: what was captured, and which events were kept.
    fn run(combos: &[SoloCombo], events: &[E]) -> (Vec<CapturedKeys>, Vec<bool>) {
        let mut recorder = KeyRecorder::new(combos);
        let mut captured = Vec::new();
        let mut kept = Vec::new();
        for event in events {
            let recorded = match event {
                D(vk) => recorder.down(RecordKey::windows(*vk)),
                U(vk) => recorder.up(&RecordKey::windows(*vk)),
            };
            captured.extend(recorded.captured);
            kept.push(recorded.swallow);
        }
        (captured, kept)
    }

    fn captured(events: &[E]) -> Vec<CapturedKeys> {
        run(&SoloCombo::ALL, events).0
    }

    fn chord(hotkey: &str) -> CapturedKeys {
        CapturedKeys::Chord { hotkey: hotkey.to_owned() }
    }

    #[test]
    fn a_lone_key_a_lone_key_with_a_second_one_and_a_chord_are_told_apart() {
        assert_eq!(captured(&[D(R_ALT), D(R_ALT), U(R_ALT)]), [CapturedKeys::Solo { key: SoloKey::RightAlt }]);
        assert_eq!(
            run(&SoloCombo::ALL, &[D(R_ALT), D(SPACE), D(SPACE), U(SPACE), U(R_ALT)]),
            (vec![CapturedKeys::SoloCombo { key: SoloKey::RightAlt, combo: SoloCombo::Space }], vec![false, true, true, true, false])
        );
        // The lone key may go up first; the space is kept to its release.
        assert_eq!(
            run(&SoloCombo::ALL, &[D(R_ALT), D(SPACE), U(R_ALT), D(SPACE), U(SPACE)]),
            (vec![CapturedKeys::SoloCombo { key: SoloKey::RightAlt, combo: SoloCombo::Space }], vec![false, true, false, true, true])
        );
        assert_eq!(captured(&[D(R_ALT), D(R_SHIFT), U(R_SHIFT), U(R_ALT)]), [CapturedKeys::SoloCombo { key: SoloKey::RightAlt, combo: SoloCombo::RightShift }]);
        assert_eq!(captured(&[D(L_CTRL), D(L_ALT), D(0x59), U(0x59), U(L_ALT), U(L_CTRL)]), [chord("Ctrl+Alt+Y")]);
        // The order of the keys does not matter to a chord's text.
        assert_eq!(captured(&[D(R_SHIFT), D(L_ALT), D(L_CTRL), D(0xBC), U(R_SHIFT), U(L_ALT), U(0xBC), U(L_CTRL)]), [chord("Ctrl+Alt+Shift+Comma")]);
    }

    /// A right-hand modifier is a modifier too: with a key that is no second key, or after another
    /// modifier, it is part of a chord, and nothing of it is kept.
    #[test]
    fn a_right_hand_modifier_still_makes_chords() {
        assert_eq!(run(&SoloCombo::ALL, &[D(R_CTRL), D(0x4B), U(0x4B), U(R_CTRL)]), (vec![chord("Ctrl+K")], vec![false; 4]));
        assert_eq!(run(&SoloCombo::ALL, &[D(L_CTRL), D(R_ALT), D(SPACE), U(SPACE), U(R_ALT), U(L_CTRL)]), (vec![chord("Ctrl+Alt+Space")], vec![false; 6]));
        // Without second keys (X11) the space makes a chord.
        assert_eq!(run(&[], &[D(R_ALT), D(SPACE), U(SPACE), U(R_ALT)]), (vec![chord("Alt+Space")], vec![false; 4]));
    }

    #[test]
    fn what_the_settings_cannot_hold_is_ignored_and_the_next_try_counts() {
        // A bare key, modifiers alone, two keys, Esc.
        assert_eq!(captured(&[D(0x41), U(0x41), D(L_CTRL), D(L_ALT), U(L_CTRL), U(L_ALT)]), []);
        assert_eq!(captured(&[D(L_CTRL), D(0x41), D(0x42), U(0x41), U(0x42), U(L_CTRL)]), []);
        assert_eq!(captured(&[D(L_CTRL), D(ESC), U(ESC), U(L_CTRL)]), []);
        // Letting go of a chord key by key is one chord, not two.
        assert_eq!(captured(&[D(L_CTRL), D(0x41), U(0x41), D(0x42), U(0x42), U(L_CTRL)]), [chord("Ctrl+A")]);
        // A key that was down before the recorder began goes up: nothing.
        assert_eq!(captured(&[U(L_CTRL), D(R_CTRL), U(R_CTRL)]), [CapturedKeys::Solo { key: SoloKey::RightCtrl }]);
        assert_eq!(captured(&[D(0x41), U(0x41), D(L_ALT), D(0x71), U(0x71), U(L_ALT)]), [chord("Alt+F2")]);
    }

    #[test]
    fn a_mouse_button_is_a_lone_key_and_is_kept_from_the_page() {
        let mut recorder = KeyRecorder::new(&SoloCombo::ALL);
        let back = RecordKey::windows_button(WindowsButton::X1).unwrap();
        assert_eq!(recorder.down(back.clone()), Recorded { captured: None, swallow: true, lone_modifier: false });
        assert!(recorder.down(RecordKey::windows(SPACE)).swallow);
        assert_eq!(
            recorder.up(&RecordKey::windows(SPACE)),
            Recorded { captured: Some(CapturedKeys::SoloCombo { key: SoloKey::MouseBack, combo: SoloCombo::Space }), swallow: true, lone_modifier: false }
        );
        assert_eq!(recorder.up(&back), Recorded { captured: None, swallow: true, lone_modifier: false });
        assert_eq!(RecordKey::macos_button(3), RecordKey::macos_button(3).filter(|key| key.solo == Some(SoloKey::MouseBack)));
        assert!(RecordKey::macos_button(0).is_none() && RecordKey::macos_button(-1).is_none(), "a click records nothing");
        assert_eq!(RecordKey::x11_button(2).and_then(|key| key.solo), Some(SoloKey::MouseMiddle));
        assert!(RecordKey::x11_button(1).is_none());
        // A button's code is no key's.
        assert_ne!(RecordKey::x11_button(9).map(|key| key.code), Some(RecordKey::x11(9, &[]).code));
    }

    /// Windows opens Start, a menu bar or switches an input method on a lone modifier's release;
    /// the hook taps its mask key at the press, and only for the first of the keys held.
    #[test]
    fn a_modifier_that_goes_down_alone_asks_for_the_mask_key() {
        let mut recorder = KeyRecorder::new(&SoloCombo::ALL);
        assert!(recorder.down(RecordKey::windows(R_ALT)).lone_modifier);
        assert!(!recorder.down(RecordKey::windows(R_ALT)).lone_modifier, "auto-repeat");
        assert!(!recorder.down(RecordKey::windows(R_SHIFT)).lone_modifier);
        let mut recorder = KeyRecorder::new(&[]);
        assert!(!recorder.down(RecordKey::windows(L_ALT)).lone_modifier, "not a lone key");
    }

    #[test]
    fn a_mac_keyboard_records_fn_and_its_left_and_right_modifiers() {
        let mut recorder = KeyRecorder::new(&SoloCombo::ALL);
        let fn_key = RecordKey::macos(0x3F);
        recorder.down(fn_key.clone());
        assert_eq!(recorder.up(&fn_key).captured, Some(CapturedKeys::Solo { key: SoloKey::Fn }));
        // Fn picks the F key; the chord is Control + F5.
        let (ctrl, f5) = (RecordKey::macos(0x3B), RecordKey::macos(0x60));
        for key in [&ctrl, &fn_key, &f5] {
            recorder.down(key.clone());
        }
        assert_eq!(recorder.up(&f5).captured, Some(chord("Ctrl+F5")));
        for (code, flag) in
            [(0x3B, 0x01), (0x3E, 0x2000), (0x3A, 0x20), (0x3D, 0x40), (0x38, 0x02), (0x3C, 0x04), (0x37, 0x08), (0x36, 0x10), (0x3F, 0x80_0000)]
        {
            assert_eq!(macos_modifier_flag(code), Some(flag), "{code:#x}");
            assert_eq!(RecordKey::macos(code).modifier.is_some(), code != 0x3F, "{code:#x}");
        }
        assert_eq!(macos_modifier_flag(0x39), None, "Caps Lock");
    }

    #[test]
    fn an_x11_keyboard_records_by_keycode_and_by_the_layouts_keysyms() {
        let mut recorder = KeyRecorder::new(&[]);
        let (ctrl, alt, y) = (RecordKey::x11(37, &[0xFFE3]), RecordKey::x11(64, &[0xFFE9]), RecordKey::x11(29, &[0x79, 0x59]));
        for key in [&alt, &ctrl, &y] {
            recorder.down(key.clone());
        }
        assert_eq!(recorder.up(&y).captured, Some(chord("Ctrl+Alt+Y")));
        assert_eq!(RecordKey::x11(108, &[0xFE03]).solo, Some(SoloKey::RightAlt));
        assert_eq!(RecordKey::x11(133, &[]).modifier, Some(ChordModifier::Meta));
        assert_eq!(RecordKey::x11(65, &[0x20]).combo, Some(SoloCombo::Space));
    }

    #[test]
    fn the_wire_names_what_was_recorded() {
        for (captured, wire) in [
            (CapturedKeys::Solo { key: SoloKey::MouseBack }, r#"{"kind":"solo","key":"mouse_back"}"#),
            (CapturedKeys::SoloCombo { key: SoloKey::RightAlt, combo: SoloCombo::Space }, r#"{"kind":"solo_combo","key":"right_alt","combo":"space"}"#),
            (chord("Ctrl+Alt+Q"), r#"{"kind":"chord","hotkey":"Ctrl+Alt+Q"}"#),
        ] {
            assert_eq!(serde_json::to_string(&captured).unwrap(), wire);
            assert_eq!(serde_json::from_str::<CapturedKeys>(wire).unwrap(), captured);
        }
    }
}
