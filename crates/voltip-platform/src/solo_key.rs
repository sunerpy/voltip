//! The lone-key trigger (docs/dictation.md §13.1): a right-hand modifier, Fn or a mouse button held
//! on its own drives a take the way the hotkey does. The global-shortcut plugin only registers
//! chords, so the shell watches these keys through each platform's low-level input hook (Windows
//! `WH_KEYBOARD_LL` / `WH_MOUSE_LL`, a macOS event tap, X11 XInput 2 raw events) and feeds what it
//! sees into a [`SoloTracker`].
//!
//! A second key that joins the held one ([`SoloCombo`]) says what the take is for. Where the hook
//! can keep it from the application in front (Windows, macOS), [`SoloFold::swallow`] says when.
//!
//! Everything here is a table or a pure state machine, tested on every host: which keys a platform
//! offers, the codes its hook reports them with, how raw input becomes press / joined / release /
//! chorded edges, and whether the keyboard layout needs the right Alt key for typing.

use serde::{Deserialize, Serialize};

use crate::HostOs;

/// A key or button that triggers a take on its own (`Settings.solo_key`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SoloKey {
    /// The right Ctrl key (Control on macOS).
    RightCtrl,
    /// The right Alt key (Option on macOS; AltGr on many European layouts).
    RightAlt,
    /// The right Shift key.
    RightShift,
    /// The right Windows / Command / Super key.
    RightMeta,
    /// The Fn (🌐) key of Apple keyboards. macOS only: on a PC keyboard Fn never reaches the OS.
    Fn,
    /// The middle mouse button (the wheel click).
    MouseMiddle,
    /// The mouse's back side button (X1).
    MouseBack,
    /// The mouse's forward side button (X2).
    MouseForward,
}

impl SoloKey {
    /// Every key, in the order the settings page lists them.
    pub const ALL: [Self; 8] =
        [Self::RightCtrl, Self::RightAlt, Self::RightShift, Self::RightMeta, Self::Fn, Self::MouseMiddle, Self::MouseBack, Self::MouseForward];

    /// Wire name (`right_ctrl`, `mouse_back`, …).
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::RightCtrl => "right_ctrl",
            Self::RightAlt => "right_alt",
            Self::RightShift => "right_shift",
            Self::RightMeta => "right_meta",
            Self::Fn => "fn",
            Self::MouseMiddle => "mouse_middle",
            Self::MouseBack => "mouse_back",
            Self::MouseForward => "mouse_forward",
        }
    }

    /// A mouse button: the hook swallows it (a held back button would otherwise navigate the
    /// browser back), and keys pressed meanwhile are no chord.
    pub const fn is_mouse(self) -> bool {
        matches!(self, Self::MouseMiddle | Self::MouseBack | Self::MouseForward)
    }

    /// The keys `os` can watch. Fn exists only on macOS; hosts without a hook offer nothing.
    pub fn available_on(os: HostOs) -> Vec<Self> {
        match os {
            HostOs::Macos => Self::ALL.to_vec(),
            HostOs::Windows | HostOs::Linux => Self::ALL.into_iter().filter(|k| *k != Self::Fn).collect(),
            HostOs::Other => Vec::new(),
        }
    }
}

impl std::fmt::Display for SoloKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.as_str())
    }
}

/// The second key pressed while the lone key ([`SoloKey`]) is held (docs/dictation.md §13.1): it
/// says what the take is for (`Settings.translate_combo`, `Settings.ask_combo`). Any other key that
/// joins the lone key is still a shortcut of the application in front. These are physical keys:
/// what the current layout types with one does not matter.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SoloCombo {
    /// The space bar.
    Space,
    /// The left Shift key.
    LeftShift,
    /// The right Shift key.
    RightShift,
    /// The right Ctrl key (Control on macOS).
    RightCtrl,
    /// The comma key.
    Comma,
    /// The full stop key.
    Period,
    /// The slash key.
    Slash,
}

impl SoloCombo {
    /// Every second key, in the order the settings page lists them.
    pub const ALL: [Self; 7] = [Self::Space, Self::LeftShift, Self::RightShift, Self::RightCtrl, Self::Comma, Self::Period, Self::Slash];

    /// Wire name (`space`, `right_shift`, …).
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Space => "space",
            Self::LeftShift => "left_shift",
            Self::RightShift => "right_shift",
            Self::RightCtrl => "right_ctrl",
            Self::Comma => "comma",
            Self::Period => "period",
            Self::Slash => "slash",
        }
    }

    /// A modifier: it is passed on to the application in front, which does nothing with one alone.
    /// The others type something, so the hook keeps them (docs/dictation.md §13.1).
    pub const fn is_modifier(self) -> bool {
        matches!(self, Self::LeftShift | Self::RightShift | Self::RightCtrl)
    }

    /// The lone key that is this very key: a key cannot join itself.
    pub const fn solo_key(self) -> Option<SoloKey> {
        match self {
            Self::RightShift => Some(SoloKey::RightShift),
            Self::RightCtrl => Some(SoloKey::RightCtrl),
            Self::Space | Self::LeftShift | Self::Comma | Self::Period | Self::Slash => None,
        }
    }
}

impl std::fmt::Display for SoloCombo {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.as_str())
    }
}

/// A mouse button as the Windows low-level mouse hook names it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WindowsButton {
    /// `WM_MBUTTONDOWN` / `WM_MBUTTONUP`.
    Middle,
    /// `WM_XBUTTONDOWN` / `WM_XBUTTONUP` with `XBUTTON1` in the high word of `mouseData`.
    X1,
    /// The same with `XBUTTON2`.
    X2,
}

/// The unassigned virtual key the Windows hook taps while a lone modifier is held (AutoHotkey's
/// "menu mask key"): Windows then no longer sees a lone Alt (which activates the menu bar of the
/// focused window on release), a lone Win (which opens Start) or a lone Shift (which an IME takes
/// as its Chinese / English switch). Applications ignore the key.
pub const WINDOWS_MASK_VK: u16 = 0xE8;

/// What Voltip stamps on every key it sends itself, its paste and its copy ("VLTP"): `dwExtraInfo` on
/// Windows, `EVENT_SOURCE_USER_DATA` on macOS. The hooks skip these keys and no others. The default
/// of enigo, which sends them, is no mark of Voltip's: remote desktops are built on enigo too.
pub const OWN_INPUT: u32 = 0x564C_5450;

/// The virtual-key code of `key` in a `KBDLLHOOKSTRUCT` (the low-level hook reports left and right
/// modifiers apart): `VK_RCONTROL`, `VK_RMENU`, `VK_RSHIFT`, `VK_RWIN`.
pub const fn windows_vk(key: SoloKey) -> Option<u16> {
    match key {
        SoloKey::RightCtrl => Some(0xA3),
        SoloKey::RightAlt => Some(0xA5),
        SoloKey::RightShift => Some(0xA1),
        SoloKey::RightMeta => Some(0x5C),
        SoloKey::Fn | SoloKey::MouseMiddle | SoloKey::MouseBack | SoloKey::MouseForward => None,
    }
}

/// The virtual-key code of a second key in a `KBDLLHOOKSTRUCT`: `VK_SPACE`, `VK_LSHIFT`,
/// `VK_RSHIFT`, `VK_RCONTROL`, `VK_OEM_COMMA`, `VK_OEM_PERIOD`, `VK_OEM_2`.
pub const fn windows_combo_vk(combo: SoloCombo) -> u16 {
    match combo {
        SoloCombo::Space => 0x20,
        SoloCombo::LeftShift => 0xA0,
        SoloCombo::RightShift => 0xA1,
        SoloCombo::RightCtrl => 0xA3,
        SoloCombo::Comma => 0xBC,
        SoloCombo::Period => 0xBE,
        SoloCombo::Slash => 0xBF,
    }
}

/// The scan code of the left Ctrl key Windows makes up in front of the right Alt key on a layout
/// with AltGr. Nobody pressed it: it neither joins a held lone key nor belongs to a recorded chord.
pub const WINDOWS_ALTGR_CTRL_SCAN: u32 = 0x21D;

/// Whether a low-level keyboard event is that made-up left Ctrl ([`WINDOWS_ALTGR_CTRL_SCAN`]).
pub const fn windows_altgr_ctrl(vk: u32, scan: u32) -> bool {
    vk == 0xA2 && scan == WINDOWS_ALTGR_CTRL_SCAN
}

/// The low-level mouse hook's name for `key`.
pub const fn windows_button(key: SoloKey) -> Option<WindowsButton> {
    match key {
        SoloKey::MouseMiddle => Some(WindowsButton::Middle),
        SoloKey::MouseBack => Some(WindowsButton::X1),
        SoloKey::MouseForward => Some(WindowsButton::X2),
        _ => None,
    }
}

/// The `kVK_*` virtual keycode a macOS `flagsChanged` event carries for `key`, and the
/// device-dependent flag (`NX_DEVICER*KEYMASK`, `kCGEventFlagMaskSecondaryFn` for Fn) that is set
/// while it is down. The flag, not the event count, says whether the key went down or up.
pub const fn macos_modifier(key: SoloKey) -> Option<(u16, u64)> {
    match key {
        SoloKey::RightCtrl => Some((0x3E, 0x2000)),
        SoloKey::RightAlt => Some((0x3D, 0x40)),
        SoloKey::RightShift => Some((0x3C, 0x04)),
        SoloKey::RightMeta => Some((0x36, 0x10)),
        SoloKey::Fn => Some((0x3F, 0x0080_0000)),
        SoloKey::MouseMiddle | SoloKey::MouseBack | SoloKey::MouseForward => None,
    }
}

/// The `kVK_*` virtual keycode of a second key, and, for a modifier (which `flagsChanged` reports),
/// the device-dependent flag that is set while it is down.
pub const fn macos_combo(combo: SoloCombo) -> (u16, Option<u64>) {
    match combo {
        SoloCombo::Space => (0x31, None),
        SoloCombo::LeftShift => (0x38, Some(0x02)),
        SoloCombo::RightShift => (0x3C, Some(0x04)),
        SoloCombo::RightCtrl => (0x3E, Some(0x2000)),
        SoloCombo::Comma => (0x2B, None),
        SoloCombo::Period => (0x2F, None),
        SoloCombo::Slash => (0x2C, None),
    }
}

/// `kCGMouseEventButtonNumber` of an `otherMouseDown` / `otherMouseUp` for `key`.
pub const fn macos_button(key: SoloKey) -> Option<i64> {
    match key {
        SoloKey::MouseMiddle => Some(2),
        SoloKey::MouseBack => Some(3),
        SoloKey::MouseForward => Some(4),
        _ => None,
    }
}

/// The X11 keycode of `key` under the evdev / libinput drivers every current X server and XWayland
/// use (Linux input code + 8): `KEY_RIGHTCTRL`, `KEY_RIGHTALT`, `KEY_RIGHTSHIFT`, `KEY_RIGHTMETA`.
/// Keycodes rather than keysyms: Right Alt is `ISO_Level3_Shift` on many layouts.
pub const fn x11_keycode(key: SoloKey) -> Option<u8> {
    match key {
        SoloKey::RightCtrl => Some(105),
        SoloKey::RightAlt => Some(108),
        SoloKey::RightShift => Some(62),
        SoloKey::RightMeta => Some(134),
        SoloKey::Fn | SoloKey::MouseMiddle | SoloKey::MouseBack | SoloKey::MouseForward => None,
    }
}

/// The X11 keycode of a second key (Linux input code + 8, as [`x11_keycode`]): `KEY_SPACE`,
/// `KEY_LEFTSHIFT`, `KEY_RIGHTSHIFT`, `KEY_RIGHTCTRL`, `KEY_COMMA`, `KEY_DOT`, `KEY_SLASH`.
pub const fn x11_combo_keycode(combo: SoloCombo) -> u8 {
    match combo {
        SoloCombo::Space => 65,
        SoloCombo::LeftShift => 50,
        SoloCombo::RightShift => 62,
        SoloCombo::RightCtrl => 105,
        SoloCombo::Comma => 59,
        SoloCombo::Period => 60,
        SoloCombo::Slash => 61,
    }
}

/// The characters layouts put on the right Alt key's level: ASCII, Latin-1, Latin Extended-A, and
/// the few beyond them that keyboards print (the euro, quotes, dashes, the Vietnamese dong, …).
fn altgr_candidates() -> impl Iterator<Item = char> {
    ('!'..='~').chain('\u{A1}'..='\u{17F}').chain("ƏəȘșȚț€₫₤₹₺₽“”„‘’‚‹›–—…•™‰ẞ∙√".chars())
}

/// Whether a Windows keyboard layout types characters with the right Alt key (AltGr), so that key
/// is no lone key for its user. `scan` answers as `VkKeyScanExW` does for the layout: the high
/// byte's bits say which modifiers type the character (1 Shift, 2 Ctrl, 4 Alt), -1 that none does.
/// AltGr is Ctrl and Alt together to Windows.
pub fn windows_layout_has_altgr(scan: impl Fn(char) -> i16) -> bool {
    altgr_candidates().any(|c| {
        let answer = scan(c);
        answer != -1 && (answer >> 8) & 0x06 == 0x06
    })
}

/// `ISO_Level3_Shift` (`X11/keysymdef.h`): what the right Alt key is on a layout with AltGr.
pub const X11_ISO_LEVEL3_SHIFT: u32 = 0xFE03;

/// Whether an X11 layout types characters with the right Alt key: `keysyms` is the row of that
/// key ([`x11_keycode`] of [`SoloKey::RightAlt`]) in the server's keyboard mapping.
pub fn x11_layout_has_altgr(keysyms: &[u32]) -> bool {
    keysyms.contains(&X11_ISO_LEVEL3_SHIFT)
}

/// The X11 button number of `key` (2 = middle, 8 = back, 9 = forward).
pub const fn x11_button(key: SoloKey) -> Option<u8> {
    match key {
        SoloKey::MouseMiddle => Some(2),
        SoloKey::MouseBack => Some(8),
        SoloKey::MouseForward => Some(9),
        _ => None,
    }
}

/// What a hook saw, already sorted against the trigger.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SoloInput {
    /// The trigger went down (auto-repeat included).
    TriggerDown,
    /// The trigger went up.
    TriggerUp,
    /// A second key went down (auto-repeat included).
    ComboDown(SoloCombo),
    /// A second key went up.
    ComboUp(SoloCombo),
    /// Any other key or mouse button went down.
    OtherDown,
}

/// Who pressed the key a hook saw (docs/dictation.md §13.1).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SoloOrigin {
    /// A keyboard or a mouse.
    Device,
    /// A program, but not Voltip: a remote desktop, which types for the finger at the other end, a key
    /// remapper, an on-screen keyboard, or one that pastes its own text.
    Injected,
}

/// What a hook reports: the trigger's edges and the hook's own health (docs/dictation.md §29).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SoloEdge {
    /// The trigger went down on its own.
    Press,
    /// It went up, alone or after a second key joined.
    Release,
    /// The hook did not see the release. It found the key up at the next input. End any
    /// hold, but never begin a take on the strength of this later input.
    MissedRelease,
    /// A second key joined it (docs/dictation.md §13.1): the take that press started is for what
    /// the second key says. The trigger is still held, and its release is reported as usual;
    /// another second key may join during the same hold.
    Joined(SoloCombo),
    /// Another key or button went down while it was held: the press was the start of a shortcut
    /// (Right Ctrl + C), not a take. Its physical release is not reported.
    Chorded,
    /// The hook was put back (the system had removed it, the computer woke, the session was
    /// unlocked, a disabled tap or a lost X connection came back). A key that was down when it came
    /// back reports no edge until it has gone up, unless something else went on hearing it: Windows'
    /// Raw Input does while the hook is gone, and the hold's release is reported as usual.
    Recovered,
    /// The hook stopped and could not be put back yet; it keeps trying, and says
    /// [`SoloEdge::Recovered`] when it is back.
    Lost(SoloLoss),
}

/// Why a hook could not be put back (`SoloEdge::Lost`; `HotkeyStatus.solo_loss`, which the settings
/// page words in the interface's language). The wire names are part of the contract.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SoloLoss {
    /// Windows refused to install the hook again.
    Hook,
    /// macOS refused the event tap: the Accessibility permission is no longer granted.
    Accessibility,
    /// The connection to the X server is gone.
    Display,
}

impl SoloLoss {
    /// Every reason.
    pub const ALL: [Self; 3] = [Self::Hook, Self::Accessibility, Self::Display];

    /// Wire name (`hook`, `accessibility`, `display`).
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Hook => "hook",
            Self::Accessibility => "accessibility",
            Self::Display => "display",
        }
    }
}

/// A set of second keys, one bit each.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct ComboSet(u8);

impl ComboSet {
    const fn bit(combo: SoloCombo) -> u8 {
        1 << combo as u8
    }

    const fn has(self, combo: SoloCombo) -> bool {
        self.0 & Self::bit(combo) != 0
    }

    const fn insert(&mut self, combo: SoloCombo) {
        self.0 |= Self::bit(combo);
    }

    /// Take `combo` out; whether it was in.
    const fn remove(&mut self, combo: SoloCombo) -> bool {
        let had = self.has(combo);
        self.0 &= !Self::bit(combo);
        had
    }
}

/// What one input means: the edge to report, and whether the hook keeps the event from the
/// application in front.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct SoloFold {
    /// The edge to report, if any.
    pub edge: Option<SoloEdge>,
    /// Keep the event: it belongs to a second key that joined the trigger and types something. A
    /// platform whose hook only observes ignores this.
    pub swallow: bool,
}

/// Raw input → edges for one trigger: auto-repeat is dropped, a second key from its table that goes
/// down during the hold is [`SoloEdge::Joined`], the first other key or button during a modifier's
/// hold turns the press into [`SoloEdge::Chorded`], and a mouse trigger never chords (typing while
/// the side button is held is not a shortcut).
///
/// A second key that joined belongs to the trigger until it goes up: its auto-repeat and its
/// release are kept from the application too, also when the trigger went up first. One that was
/// down before the trigger joins nothing.
///
/// A program may press the trigger as well as a finger ([`SoloOrigin`]), and then its keys count
/// for that hold. While a finger holds the trigger, they say nothing ([`Self::hears`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SoloTracker {
    chords: bool,
    /// The second keys that may join.
    combos: ComboSet,
    held: bool,
    chorded: bool,
    /// The second keys that are down, and those of them that joined the trigger.
    down: ComboSet,
    joined: ComboSet,
    /// A finger on a device holds the trigger.
    by_device: bool,
}

impl SoloTracker {
    /// A tracker for `key`, with nothing held and no second key.
    pub const fn new(key: SoloKey) -> Self {
        Self { chords: !key.is_mouse(), combos: ComboSet(0), held: false, chorded: false, down: ComboSet(0), joined: ComboSet(0), by_device: false }
    }

    /// A tracker for `key` that `combos` may join. A key cannot join itself, so that one is left
    /// out.
    pub fn with_combos(key: SoloKey, combos: &[SoloCombo]) -> Self {
        let mut tracker = Self::new(key);
        for combo in combos.iter().filter(|combo| combo.solo_key() != Some(key)) {
            tracker.combos.insert(*combo);
        }
        tracker
    }

    /// This tracker for a hook that starts, or has just come back (docs/dictation.md §29), when the
    /// trigger is physically `down` or not. A trigger held across the gap is let go without an edge: its
    /// auto-repeat and its release report nothing, so a press the hook never saw neither starts a
    /// take nor ends one; the next press after it is a take again. No second key counts as joined:
    /// one that is still down goes to the application rather than being kept for good.
    pub const fn resumed(self, down: bool) -> Self {
        // `chorded` is what keeps a release from being reported: the press it ends was never one.
        // Nobody knows who holds it, so whoever lets go of it does.
        Self { held: down, chorded: down, by_device: false, down: ComboSet(0), joined: ComboSet(0), ..self }
    }

    /// Whether the trigger is down, as far as the input says.
    pub const fn held(&self) -> bool {
        self.held
    }

    /// Whether input of `origin` counts now: not a program's while a finger holds the trigger.
    pub const fn hears(&self, origin: SoloOrigin) -> bool {
        matches!(origin, SoloOrigin::Device) || !(self.held && self.by_device)
    }

    /// Fold one input of a device or a program.
    pub fn fold_from(&mut self, origin: SoloOrigin, input: SoloInput) -> SoloFold {
        if !self.hears(origin) {
            // Only what it had pressed before the trigger goes up again.
            if let SoloInput::ComboUp(combo) = input
                && !self.joined.has(combo)
            {
                self.down.remove(combo);
            }
            return SoloFold::default();
        }
        let fold = self.step(input);
        if fold.edge == Some(SoloEdge::Press) {
            let by_device = matches!(origin, SoloOrigin::Device);
            // What joined the other hand's hold may go up unheard now: it is the application's again.
            if by_device != self.by_device {
                self.joined = ComboSet::default();
            }
            self.by_device = by_device;
        }
        fold
    }

    /// As [`Self::fold_from`], for an input that has reached the application in front already. A second
    /// key that it saw go down, or repeat, is the application's, so it sees it go up.
    pub fn fold_passed(&mut self, origin: SoloOrigin, input: SoloInput) -> Option<SoloEdge> {
        let edge = self.fold_from(origin, input).edge;
        if let SoloInput::ComboDown(combo) = input {
            self.joined.remove(combo);
        }
        edge
    }

    /// Fold one input of a device; the edge to report, if any.
    pub fn feed(&mut self, input: SoloInput) -> Option<SoloEdge> {
        self.fold(input).edge
    }

    /// The key had gone up before the next event and its release was lost (Windows, §29.1).
    pub fn missed_release(&mut self) -> Option<SoloEdge> {
        self.feed(SoloInput::TriggerUp).map(|_| SoloEdge::MissedRelease)
    }

    /// Fold one input of a device: the edge to report and whether the hook keeps the event.
    pub fn fold(&mut self, input: SoloInput) -> SoloFold {
        self.fold_from(SoloOrigin::Device, input)
    }

    fn step(&mut self, input: SoloInput) -> SoloFold {
        let edge = match input {
            SoloInput::ComboDown(combo) if self.combos.has(combo) => return self.combo_down(combo),
            SoloInput::ComboUp(combo) => {
                self.down.remove(combo);
                return SoloFold { edge: None, swallow: self.joined.remove(combo) && !combo.is_modifier() };
            }
            SoloInput::TriggerDown if self.held => None,
            SoloInput::TriggerDown => {
                self.held = true;
                self.chorded = false;
                Some(SoloEdge::Press)
            }
            SoloInput::TriggerUp if !self.held => None,
            SoloInput::TriggerUp => {
                self.held = false;
                (!std::mem::take(&mut self.chorded)).then_some(SoloEdge::Release)
            }
            SoloInput::ComboDown(_) | SoloInput::OtherDown if self.held && self.chords && !self.chorded => {
                self.chorded = true;
                Some(SoloEdge::Chorded)
            }
            SoloInput::ComboDown(_) | SoloInput::OtherDown => None,
        };
        SoloFold { edge, swallow: false }
    }

    fn combo_down(&mut self, combo: SoloCombo) -> SoloFold {
        let first = !self.down.has(combo);
        self.down.insert(combo);
        let joins = first && self.held && !self.chorded;
        if joins {
            self.joined.insert(combo);
        }
        SoloFold { edge: joins.then_some(SoloEdge::Joined(combo)), swallow: self.joined.has(combo) && !combo.is_modifier() }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    use SoloCombo::{Comma, LeftShift, RightCtrl, RightShift, Space};
    use SoloEdge::{Chorded, Joined, Press, Release};
    use SoloInput::{ComboDown, ComboUp, OtherDown, TriggerDown, TriggerUp};

    fn run(key: SoloKey, inputs: &[SoloInput]) -> Vec<Option<SoloEdge>> {
        let mut tracker = SoloTracker::new(key);
        inputs.iter().map(|input| tracker.feed(*input)).collect()
    }

    #[test]
    fn a_lone_press_is_a_press_and_a_release_and_auto_repeat_is_dropped() {
        assert_eq!(run(SoloKey::RightCtrl, &[TriggerDown, TriggerDown, TriggerDown, TriggerUp]), vec![Some(Press), None, None, Some(Release)]);
        // An up without a down (the hook started while the key was held) and a stray other key.
        assert_eq!(run(SoloKey::RightCtrl, &[TriggerUp, OtherDown, TriggerDown, TriggerUp]), vec![None, None, Some(Press), Some(Release)]);
    }

    /// Windows can miss a release over a UAC prompt and notice it only at the next click
    /// (`regression_what_follows_a_missed_release_is_no_shortcut`). A regular release here
    /// would start a new dictation on that unrelated click in toggle mode.
    #[test]
    fn regression_late_evidence_of_a_release_is_not_a_fresh_key_up() {
        let mut tracker = SoloTracker::with_combos(SoloKey::RightAlt, &[Space]);
        for joined in [false, true] {
            assert_eq!(tracker.feed(TriggerDown), Some(Press));
            if joined {
                assert_eq!(tracker.feed(ComboDown(Space)), Some(Joined(Space)));
            }
            assert_eq!(tracker.missed_release(), Some(SoloEdge::MissedRelease));
            assert!(!tracker.held());
            assert_eq!(tracker.feed(TriggerUp), None, "a late report cannot release twice");
            if joined {
                assert!(tracker.fold(ComboUp(Space)).swallow);
            }
        }
        assert_eq!(tracker.feed(TriggerDown), Some(Press));
        assert_eq!(tracker.feed(OtherDown), Some(Chorded));
        assert_eq!(tracker.missed_release(), None, "a chord has no further edge");
        assert_eq!(tracker.feed(TriggerDown), Some(Press));
        assert_eq!(tracker.feed(TriggerUp), Some(Release));
    }

    #[test]
    fn regression_a_modifier_joined_by_another_key_is_a_chord_not_a_take() {
        // Right Ctrl + C: the press, then Chorded once, then nothing for the rest of the hold.
        assert_eq!(run(SoloKey::RightCtrl, &[TriggerDown, OtherDown, OtherDown, TriggerDown, TriggerUp]), vec![Some(Press), Some(Chorded), None, None, None]);
        // The next lone press is a take again.
        assert_eq!(
            run(SoloKey::RightAlt, &[TriggerDown, OtherDown, TriggerUp, TriggerDown, TriggerUp]),
            vec![Some(Press), Some(Chorded), None, Some(Press), Some(Release)]
        );
        // A key held before the trigger went down is no chord.
        assert_eq!(run(SoloKey::RightShift, &[OtherDown, TriggerDown, TriggerUp]), vec![None, Some(Press), Some(Release)]);
    }

    /// docs/dictation.md §13.1: a remote desktop types for the finger, and Windows calls all of it
    /// injected. The trigger it presses is a press, and what follows during that hold counts.
    #[test]
    fn regression_a_trigger_pressed_by_injected_input_hears_the_injected_keys_after_it() {
        let mut tracker = SoloTracker::with_combos(SoloKey::RightAlt, &[Space]);
        let mut remote = |input| tracker.fold_from(SoloOrigin::Injected, input).edge;
        assert_eq!(
            [TriggerDown, TriggerDown, ComboDown(Space), ComboUp(Space), TriggerUp].map(&mut remote),
            [Some(Press), None, Some(Joined(Space)), None, Some(Release)]
        );
        assert_eq!([TriggerDown, OtherDown, TriggerUp].map(&mut remote), [Some(Press), Some(Chorded), None]);
        // A remapper made the trigger of another key; the space is the keyboard's own.
        assert_eq!(remote(TriggerDown), Some(Press));
        assert_eq!(tracker.fold(ComboDown(Space)).edge, Some(Joined(Space)));
        assert_eq!(tracker.fold(TriggerUp).edge, Some(Release), "whoever says so");
    }

    /// docs/dictation.md §13.1: while the finger holds the trigger, what a program types is
    /// neither a second key, nor a shortcut, nor the release.
    #[test]
    fn injected_input_says_nothing_while_the_finger_holds_the_trigger() {
        let mut tracker = SoloTracker::with_combos(SoloKey::RightAlt, &[Space]);
        // A space a program pressed before, and lets go of during the hold.
        assert_eq!(tracker.fold_from(SoloOrigin::Injected, ComboDown(Space)), SoloFold::default());
        assert_eq!(tracker.fold(TriggerDown).edge, Some(Press));
        assert!(!tracker.hears(SoloOrigin::Injected) && tracker.hears(SoloOrigin::Device));
        for input in [ComboUp(Space), OtherDown, ComboDown(Space), ComboUp(Space), TriggerUp, TriggerDown] {
            assert_eq!(tracker.fold_from(SoloOrigin::Injected, input), SoloFold::default(), "{input:?}");
        }
        assert!(tracker.held());
        assert_eq!(tracker.fold(ComboDown(Space)), SoloFold { edge: Some(Joined(Space)), swallow: true }, "the finger's own space joins");
        assert_eq!(tracker.fold_from(SoloOrigin::Injected, ComboUp(Space)), SoloFold::default());
        assert_eq!(tracker.fold(ComboUp(Space)), SoloFold { edge: None, swallow: true });
        assert_eq!(tracker.fold(TriggerUp).edge, Some(Release));
        assert!(tracker.hears(SoloOrigin::Injected));
    }

    /// A space of a remote desktop still down when the finger takes the trigger: its release
    /// goes unheard, and must not leave a space that nobody presses.
    #[test]
    fn regression_a_second_key_of_the_other_hand_does_not_stay_down() {
        let mut tracker = SoloTracker::with_combos(SoloKey::RightAlt, &[Space]);
        for input in [TriggerDown, ComboDown(Space), TriggerUp] {
            tracker.fold_from(SoloOrigin::Injected, input);
        }
        assert_eq!(tracker.fold(TriggerDown).edge, Some(Press));
        assert_eq!(tracker.fold_from(SoloOrigin::Injected, ComboUp(Space)), SoloFold::default());
        assert_eq!(tracker.fold(ComboDown(Space)), SoloFold { edge: Some(Joined(Space)), swallow: true }, "the finger's own space joins");
        assert_eq!(tracker.fold(ComboUp(Space)), SoloFold { edge: None, swallow: true });
        assert_eq!(tracker.fold(TriggerUp).edge, Some(Release));
        assert_eq!(tracker.fold(ComboDown(Space)), SoloFold::default(), "the next space is the user's own");
    }

    /// docs/dictation.md §29.1: a space that went past the hook joins the trigger, and the application
    /// in front has it: neither its auto-repeat nor its release is kept. The next one is.
    #[test]
    fn a_second_key_that_is_through_already_joins_and_is_not_kept() {
        let mut tracker = SoloTracker::with_combos(SoloKey::RightAlt, &[Space, Comma]);
        assert_eq!(tracker.fold(TriggerDown).edge, Some(Press));
        assert_eq!(tracker.fold(ComboDown(Comma)), SoloFold { edge: Some(Joined(Comma)), swallow: true });
        assert_eq!(tracker.fold_passed(SoloOrigin::Device, ComboDown(Space)), Some(Joined(Space)));
        assert_eq!([ComboDown(Space), ComboUp(Space)].map(|input| tracker.fold(input)), [SoloFold::default(); 2]);
        assert!(tracker.fold(ComboUp(Comma)).swallow, "the hook kept this one");
        assert_eq!(tracker.fold(ComboDown(Space)), SoloFold { edge: Some(Joined(Space)), swallow: true });
        // Its auto-repeat alone got through: the application has a space that goes up again.
        assert_eq!(tracker.fold_passed(SoloOrigin::Device, ComboDown(Space)), None);
        assert_eq!(tracker.fold(ComboUp(Space)), SoloFold::default());
    }

    /// docs/dictation.md §29: nobody knows who holds a trigger that is down when its hook comes
    /// back, so either release ends it. Otherwise a remote desktop's trigger would count as held for good.
    #[test]
    fn a_trigger_held_when_its_hook_comes_back_is_let_go_by_either_kind_of_input() {
        for origin in [SoloOrigin::Device, SoloOrigin::Injected] {
            let mut tracker = SoloTracker::new(SoloKey::RightAlt).resumed(true);
            assert_eq!([TriggerDown, TriggerUp, TriggerDown, TriggerUp].map(|i| tracker.fold_from(origin, i).edge), [None, None, Some(Press), Some(Release)]);
        }
    }

    /// docs/dictation.md §13.1: the settings, the hotkey status and the interface name the second
    /// keys by these words.
    #[test]
    fn the_second_keys_have_their_wire_names_and_a_key_cannot_join_itself() {
        let names: Vec<&str> = SoloCombo::ALL.into_iter().map(SoloCombo::as_str).collect();
        assert_eq!(names, ["space", "left_shift", "right_shift", "right_ctrl", "comma", "period", "slash"]);
        for combo in SoloCombo::ALL {
            let wire = serde_json::to_string(&combo).unwrap();
            assert_eq!(wire, format!("\"{}\"", combo.as_str()));
            assert_eq!(serde_json::from_str::<SoloCombo>(&wire).unwrap(), combo);
            assert_eq!(combo.to_string(), combo.as_str());
        }
        let same: Vec<(SoloCombo, SoloKey)> = SoloCombo::ALL.into_iter().filter_map(|c| c.solo_key().map(|k| (c, k))).collect();
        assert_eq!(same, [(SoloCombo::RightShift, SoloKey::RightShift), (SoloCombo::RightCtrl, SoloKey::RightCtrl)]);
    }

    /// docs/dictation.md §29: a hook put back while its key is held starts no take with that hold.
    #[test]
    fn regression_a_hook_that_comes_back_during_a_hold_reports_nothing_until_the_next_press() {
        let mut tracker = SoloTracker::new(SoloKey::RightShift).resumed(true);
        assert!(tracker.held());
        assert_eq!([TriggerDown, TriggerDown, OtherDown, TriggerUp].map(|i| tracker.feed(i)), [None, None, None, None]);
        assert_eq!([TriggerDown, TriggerUp].map(|i| tracker.feed(i)), [Some(Press), Some(Release)]);
        let mut mouse = SoloTracker::new(SoloKey::MouseBack).resumed(true);
        assert_eq!([TriggerDown, TriggerUp, TriggerDown, TriggerUp].map(|i| mouse.feed(i)), [None, None, Some(Press), Some(Release)]);
        // Nothing held: a new tracker.
        assert_eq!(SoloTracker::new(SoloKey::RightCtrl).resumed(false), SoloTracker::new(SoloKey::RightCtrl));
    }

    /// The folds of `inputs` with every second key in the table.
    fn folds(key: SoloKey, inputs: &[SoloInput]) -> Vec<(Option<SoloEdge>, bool)> {
        let mut tracker = SoloTracker::with_combos(key, &SoloCombo::ALL);
        inputs
            .iter()
            .map(|input| {
                let fold = tracker.fold(*input);
                (fold.edge, fold.swallow)
            })
            .collect()
    }

    /// docs/dictation.md §13.1: a second key during the hold says what the take is for; the
    /// trigger's release still ends it, and the application in front never sees the space.
    #[test]
    fn a_second_key_joins_the_held_trigger_and_what_it_types_is_kept() {
        assert_eq!(
            folds(SoloKey::RightAlt, &[TriggerDown, ComboDown(Space), ComboDown(Space), TriggerDown, ComboUp(Space), TriggerUp]),
            [(Some(Press), false), (Some(Joined(Space)), true), (None, true), (None, false), (None, true), (Some(Release), false)]
        );
        // A modifier types nothing: it is passed on.
        assert_eq!(
            folds(SoloKey::RightAlt, &[TriggerDown, ComboDown(RightShift), ComboDown(RightShift), ComboUp(RightShift), TriggerUp]),
            [(Some(Press), false), (Some(Joined(RightShift)), false), (None, false), (None, false), (Some(Release), false)]
        );
        // The mouse trigger never chords, and a second key joins it all the same.
        assert_eq!(
            folds(SoloKey::MouseBack, &[TriggerDown, OtherDown, ComboDown(Space), ComboUp(Space), TriggerUp]),
            [(Some(Press), false), (None, false), (Some(Joined(Space)), true), (None, true), (Some(Release), false)]
        );
    }

    #[test]
    fn a_joined_key_let_go_after_the_trigger_is_kept_to_its_release() {
        assert_eq!(
            folds(SoloKey::RightAlt, &[TriggerDown, ComboDown(Space), TriggerUp, ComboDown(Space), ComboUp(Space), ComboDown(Space), ComboUp(Space)]),
            [
                (Some(Press), false),
                (Some(Joined(Space)), true),
                (Some(Release), false),
                (None, true),
                (None, true),
                // The next space is the user's own.
                (None, false),
                (None, false)
            ]
        );
    }

    #[test]
    fn a_second_key_that_was_down_first_joins_nothing() {
        assert_eq!(
            folds(SoloKey::RightAlt, &[ComboDown(Space), TriggerDown, ComboDown(Space), ComboUp(Space), ComboDown(Space), ComboUp(Space), TriggerUp]),
            [
                (None, false),
                (Some(Press), false),
                // Its auto-repeat goes on typing, and so does its release.
                (None, false),
                (None, false),
                // Pressed again during the hold, it joins.
                (Some(Joined(Space)), true),
                (None, true),
                (Some(Release), false)
            ]
        );
    }

    #[test]
    fn one_hold_can_be_joined_by_another_second_key_and_a_shortcut_still_ends_it() {
        assert_eq!(
            folds(SoloKey::RightAlt, &[TriggerDown, ComboDown(RightShift), ComboUp(RightShift), ComboDown(Space), ComboUp(Space), TriggerUp]),
            [(Some(Press), false), (Some(Joined(RightShift)), false), (None, false), (Some(Joined(Space)), true), (None, true), (Some(Release), false)]
        );
        // Another key after the second one: a shortcut. A second key pressed during a shortcut is
        // part of it, so it reports nothing and is passed on; one that had joined stays kept.
        assert_eq!(
            folds(SoloKey::RightAlt, &[TriggerDown, ComboDown(Comma), OtherDown, ComboDown(Space), ComboUp(Space), ComboUp(Comma), TriggerUp]),
            [(Some(Press), false), (Some(Joined(Comma)), true), (Some(Chorded), false), (None, false), (None, false), (None, true), (None, false)]
        );
    }

    /// Without the second keys (the user set none, X11) they are keys like any other: Right Alt +
    /// Space is a shortcut of the application in front.
    #[test]
    fn a_key_outside_the_table_is_a_chord_and_a_key_cannot_join_itself() {
        assert_eq!(run(SoloKey::RightAlt, &[TriggerDown, ComboDown(Space), ComboUp(Space), TriggerUp]), [Some(Press), Some(Chorded), None, None]);
        let mut tracker = SoloTracker::with_combos(SoloKey::RightAlt, &[RightShift]);
        assert_eq!(tracker.fold(TriggerDown).edge, Some(Press));
        assert_eq!(tracker.fold(ComboDown(Space)), SoloFold { edge: Some(Chorded), swallow: false });
        for (key, own) in [(SoloKey::RightCtrl, RightCtrl), (SoloKey::RightShift, RightShift)] {
            let mut tracker = SoloTracker::with_combos(key, &SoloCombo::ALL);
            assert_eq!(tracker.feed(TriggerDown), Some(Press));
            assert_eq!(tracker.feed(ComboDown(own)), Some(Chorded), "{key}");
        }
    }

    /// docs/dictation.md §29: nothing stays kept across a gap, or the user's next space would
    /// vanish.
    #[test]
    fn a_hook_that_comes_back_forgets_the_second_keys_but_not_its_table() {
        let mut tracker = SoloTracker::with_combos(SoloKey::RightAlt, &[Space, LeftShift]);
        assert_eq!([TriggerDown, ComboDown(Space)].map(|i| tracker.feed(i)), [Some(Press), Some(Joined(Space))]);
        let mut tracker = tracker.resumed(true);
        assert_eq!(tracker.fold(ComboDown(Space)), SoloFold::default());
        assert_eq!(tracker.fold(ComboUp(Space)), SoloFold::default());
        assert_eq!(tracker.fold(TriggerUp), SoloFold::default());
        assert_eq!([TriggerDown, ComboDown(LeftShift), TriggerUp].map(|i| tracker.feed(i)), [Some(Press), Some(Joined(LeftShift)), Some(Release)]);
    }

    /// docs/dictation.md §29.1: the computer slept while Right Alt and the space were held. The space,
    /// whose release nobody saw, is not kept from the user's text.
    #[test]
    fn a_second_key_held_while_nobody_watched_is_forgotten() {
        let mut tracker = SoloTracker::with_combos(SoloKey::RightAlt, &[Space]);
        assert_eq!([TriggerDown, ComboDown(Space)].map(|input| tracker.feed(input)), [Some(Press), Some(Joined(Space))]);
        let mut tracker = tracker.resumed(true);
        assert_eq!([ComboUp(Space), TriggerUp, ComboDown(Space)].map(|input| tracker.fold(input)), [SoloFold::default(); 3], "the next space is typed");
    }

    #[test]
    fn every_platform_names_the_second_keys_and_they_agree_with_the_lone_keys() {
        for combo in SoloCombo::ALL {
            if let Some(key) = combo.solo_key() {
                assert_eq!(Some(windows_combo_vk(combo)), windows_vk(key), "{combo}");
                assert_eq!(macos_modifier(key), Some((macos_combo(combo).0, macos_combo(combo).1.unwrap())), "{combo}");
                assert_eq!(Some(x11_combo_keycode(combo)), x11_keycode(key), "{combo}");
            }
            assert_eq!(macos_combo(combo).1.is_some(), combo.is_modifier(), "{combo}: only a modifier comes as flagsChanged");
        }
        let distinct = |mut codes: Vec<u32>| {
            let n = codes.len();
            codes.sort_unstable();
            codes.dedup();
            assert_eq!(codes.len(), n);
        };
        distinct(SoloCombo::ALL.into_iter().map(|c| u32::from(windows_combo_vk(c))).collect());
        distinct(SoloCombo::ALL.into_iter().map(|c| u32::from(macos_combo(c).0)).collect());
        distinct(SoloCombo::ALL.into_iter().map(|c| u32::from(x11_combo_keycode(c))).collect());
        assert_eq!(windows_combo_vk(Space), 0x20);
        assert_eq!(macos_combo(LeftShift), (0x38, Some(0x02)));
        assert_eq!(x11_combo_keycode(Comma), 59);
    }

    /// `VkKeyScanExW`'s answers: the euro on AltGr+E (German), on Ctrl+Alt+4 (United Kingdom),
    /// nothing with Ctrl and Alt on the US layout.
    #[test]
    fn a_windows_layout_that_types_with_ctrl_and_alt_has_altgr() {
        let us = |c: char| match c {
            '@' => 0x0132,
            '{' => 0x01DB,
            'a'..='z' => (c as i16) - 0x20,
            _ => -1,
        };
        assert!(!windows_layout_has_altgr(us));
        assert!(windows_layout_has_altgr(|c| if c == '€' { 0x0645 } else { us(c) }), "German");
        assert!(windows_layout_has_altgr(|c| if c == 'ą' { 0x0641 } else { us(c) }), "Polish");
        assert!(windows_layout_has_altgr(|c| if c == '`' { 0x0731 } else { us(c) }), "with Shift too");
        // Ctrl alone types control characters, Alt alone nothing: neither is AltGr.
        assert!(!windows_layout_has_altgr(|c| if c == '[' { 0x02DB } else { us(c) }));
        assert!(!windows_layout_has_altgr(|c| if c == '[' { 0x04DB } else { us(c) }));
        assert!(!windows_layout_has_altgr(|_| -1), "a layout that types none of them");
    }

    #[test]
    fn the_left_ctrl_windows_makes_up_for_altgr_is_told_by_its_scan_code() {
        assert!(windows_altgr_ctrl(0xA2, 0x21D));
        assert!(!windows_altgr_ctrl(0xA2, 0x1D), "the left Ctrl key itself");
        assert!(!windows_altgr_ctrl(0xA3, 0x21D), "only ever the left one");
    }

    #[test]
    fn an_x11_layout_with_level_3_on_the_right_alt_key_has_altgr() {
        assert!(x11_layout_has_altgr(&[0xFE03, 0xFF7E, 0xFE03, 0xFF7E]));
        assert!(!x11_layout_has_altgr(&[0xFFEA, 0xFFE8, 0xFFEA, 0xFFE8]), "Alt_R");
        assert!(!x11_layout_has_altgr(&[]));
    }

    #[test]
    fn a_mouse_trigger_never_chords() {
        assert_eq!(run(SoloKey::MouseBack, &[TriggerDown, OtherDown, OtherDown, TriggerUp]), vec![Some(Press), None, None, Some(Release)]);
    }

    #[test]
    fn every_platform_names_the_keys_it_offers() {
        for key in SoloKey::available_on(HostOs::Windows) {
            assert!(windows_vk(key).is_some() ^ windows_button(key).is_some(), "{key}");
        }
        for key in SoloKey::available_on(HostOs::Linux) {
            assert!(x11_keycode(key).is_some() ^ x11_button(key).is_some(), "{key}");
        }
        for key in SoloKey::available_on(HostOs::Macos) {
            assert!(macos_modifier(key).is_some() ^ macos_button(key).is_some(), "{key}");
        }
        assert!(SoloKey::available_on(HostOs::Macos).contains(&SoloKey::Fn));
        assert!(!SoloKey::available_on(HostOs::Windows).contains(&SoloKey::Fn));
        assert!(!SoloKey::available_on(HostOs::Linux).contains(&SoloKey::Fn));
        assert!(SoloKey::available_on(HostOs::Other).is_empty());
        // Codes are distinct within a platform.
        let mut vks: Vec<u16> = SoloKey::ALL.into_iter().filter_map(windows_vk).collect();
        vks.push(WINDOWS_MASK_VK);
        let n = vks.len();
        vks.sort_unstable();
        vks.dedup();
        assert_eq!(vks.len(), n);
        let flags: Vec<u64> = SoloKey::ALL.into_iter().filter_map(macos_modifier).map(|(_, flag)| flag).collect();
        assert!(flags.iter().all(|f| f.count_ones() == 1));
        assert_eq!(flags.iter().fold(0, |acc, f| acc | f).count_ones() as usize, flags.len());
    }

    #[test]
    fn wire_names_round_trip() {
        for key in SoloKey::ALL {
            let json = serde_json::to_string(&key).unwrap();
            assert_eq!(json, format!("\"{}\"", key.as_str()));
            assert_eq!(serde_json::from_str::<SoloKey>(&json).unwrap(), key);
            assert_eq!(key.to_string(), key.as_str());
        }
        assert!(serde_json::from_str::<SoloKey>("\"left_ctrl\"").is_err());
        for loss in SoloLoss::ALL {
            let json = serde_json::to_string(&loss).unwrap();
            assert_eq!(json, format!("\"{}\"", loss.as_str()));
            assert_eq!(serde_json::from_str::<SoloLoss>(&json).unwrap(), loss);
        }
        assert!(serde_json::from_str::<SoloLoss>("\"permission\"").is_err());
    }
}
