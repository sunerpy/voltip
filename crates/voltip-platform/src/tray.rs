//! The tray icon and its menu (docs/dictation.md §15.4).
//!
//! The icon is the app mark, one black stroke on a white rounded square, drawn to RGBA at runtime
//! from the outlines of `packages/shared/src/logo.ts`, so it is crisp at whatever size the platform
//! draws and no per-state asset has to be shipped or kept in sync. A badge in the square's
//! bottom-right corner shows the dictation phase. Windows gets the whole mark, the same the window
//! icon shows; macOS gets a *template* (the stroke alone, black on transparent) that the menu bar
//! tints for its light and dark appearance. The menu's labels come in the UI's languages.

use crate::HostOs;

/// What the tray shows.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum TrayGlyph {
    /// The mark alone: ready, nothing in flight (also the `done` / `failed` / `cancelled` dwell).
    Idle,
    /// A filled badge (red on the colour mark): the microphone is open.
    Listening,
    /// A blue badge on the colour mark, a ring badge on the template: transcribing / refining /
    /// inserting.
    Processing,
}

impl TrayGlyph {
    /// The glyph for a `DictationPhase` wire name (`idle`, `listening`, `processing`, `done`, …).
    /// Unknown names read as idle, so a new phase can never leave a stale "listening" icon.
    pub fn from_phase_name(phase: &str) -> Self {
        match phase {
            "listening" => Self::Listening,
            "processing" => Self::Processing,
            _ => Self::Idle,
        }
    }
}

/// How the mark is drawn.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum TrayStyle {
    /// The whole mark, its badges in colour (the Windows notification area).
    Color,
    /// A template image (the macOS menu bar): the stroke alone in black; the menu bar keeps only
    /// the alpha and tints it.
    Template,
}

impl TrayStyle {
    /// The style `os` draws its tray icon in.
    pub const fn for_host(os: HostOs) -> Self {
        match os {
            HostOs::Macos => Self::Template,
            HostOs::Windows | HostOs::Linux | HostOs::Other => Self::Color,
        }
    }
}

/// macOS draws a status item 18 pt tall (tray-icon scales the image to that height): 36 px is one
/// image pixel per screen pixel on a Retina display.
pub const MACOS_TRAY_ICON_SIZE: u32 = 36;
/// Windows draws notification-area icons at the small-icon size (`SM_CXSMICON`: 16 px at 100 %
/// scaling, 32 px at 200 %); this is the size when the shell could not ask.
pub const WINDOWS_TRAY_ICON_SIZE: u32 = 32;
/// The sizes [`tray_icon_size`] hands out; a system metric outside them is clamped.
pub const TRAY_ICON_SIZES: std::ops::RangeInclusive<u32> = 16..=64;

/// The pixel size to render for `os`: on Windows the small-icon size the system reported
/// (`None` when it could not be read), clamped to [`TRAY_ICON_SIZES`], so the shell never scales
/// the image and blurs the mark.
pub fn tray_icon_size(os: HostOs, system_small_icon: Option<u32>) -> u32 {
    match os {
        HostOs::Macos => MACOS_TRAY_ICON_SIZE,
        HostOs::Windows | HostOs::Linux | HostOs::Other => {
            system_small_icon.unwrap_or(WINDOWS_TRAY_ICON_SIZE).clamp(*TRAY_ICON_SIZES.start(), *TRAY_ICON_SIZES.end())
        }
    }
}

// The image is a 100 × 100 space: `logo.ts`'s 1024 canvas scaled by 100 / 1024.
const K: f64 = 100.0 / 1024.0;
const WHITE: [u8; 3] = [0xFF, 0xFF, 0xFF];
const INK: [u8; 3] = [0, 0, 0];
/// The listening badge on the colour mark: a recording red.
pub const LISTENING_RGB: [u8; 3] = [0xEF, 0x44, 0x44];
/// The processing badge on the colour mark: the app accent.
pub const PROCESSING_RGB: [u8; 3] = [0x2F, 0x6F, 0xED];
const SQUARE_RADIUS: f64 = 232.0 * K;
/// The stroke, as in `logo.ts`: its body, and the loop it ends in.
const OUTLINES: [&str; 2] = [
    "M131 590 C87 581 84 539 110 488 C167 376 282 281 371 282 C477 283 505 369 470 498 C448 581 410 698 451 698 C491 698 611 561 700 411 L775 453 C675 634 537 843 391 843 C265 843 250 722 284 566 C307 462 335 413 311 413 C276 413 220 507 199 547 C182 578 160 596 131 590Z",
    "M687 434 C744 347 779 278 740 252 C701 225 644 289 654 348 C668 432 798 444 896 377 C943 345 966 388 934 430 C843 550 597 535 580 369 C567 246 668 139 780 168 C886 195 867 315 765 471Z",
];
/// Where the outlines sit on the 1024 canvas: `translate(18 19) scale(0.963)`.
const OUTLINE_AT: (f64, f64) = (18.0, 19.0);
const OUTLINE_SCALE: f64 = 0.963;
/// Straight pieces a curve is drawn with.
const CURVE_STEPS: u32 = 24;
/// The colour badge is centred where the square's bottom-right corner arc is, so badge plus its
/// white gap fill that corner exactly, below the stroke.
const BADGE_CENTRE: (f64, f64) = (100.0 - SQUARE_RADIUS, 100.0 - SQUARE_RADIUS);
const BADGE_RADIUS: f64 = 16.0;
const BADGE_GAP_RADIUS: f64 = SQUARE_RADIUS;
/// The template badge sits in the image's bottom-right corner; its gap is cut out of whatever it
/// overlaps.
const TEMPLATE_BADGE_CENTRE: (f64, f64) = (81.0, 81.0);
const TEMPLATE_BADGE_RADIUS: f64 = 17.0;
/// The hole of the template's processing ring.
const TEMPLATE_BADGE_HOLE_RADIUS: f64 = 9.5;
const TEMPLATE_BADGE_GAP_RADIUS: f64 = 23.0;
/// Samples per pixel side (8 × 8 per pixel) for the anti-aliased edges.
const SUBSAMPLES: u32 = 8;

/// The stroke's outlines as closed polygons in the 100-unit image.
#[derive(Clone, Debug)]
struct Stroke(Vec<Vec<(f64, f64)>>);

impl Stroke {
    fn new() -> Self {
        Self(OUTLINES.iter().map(|outline| polygon(outline)).collect())
    }

    /// Where the row at `v` runs inside the stroke. Each outline is filled by the nonzero rule, as
    /// SVG does: the loop crosses itself, and the even-odd rule would leave a hole there.
    fn row(&self, v: f64) -> Vec<(f64, f64)> {
        let mut inside = Vec::new();
        for polygon in &self.0 {
            let ends = polygon.iter().skip(1).chain(polygon.first());
            let mut crossings: Vec<(f64, i32)> = polygon
                .iter()
                .zip(ends)
                .filter(|((_, v0), (_, v1))| (*v0 <= v) != (*v1 <= v))
                .map(|(&(u0, v0), &(u1, v1))| (u0 + (v - v0) * (u1 - u0) / (v1 - v0), if v1 > v0 { 1 } else { -1 }))
                .collect();
            crossings.sort_by(|a, b| a.0.total_cmp(&b.0));
            let (mut winding, mut start) = (0, 0.0);
            for (u, turn) in crossings {
                if winding == 0 {
                    start = u;
                }
                winding += turn;
                if winding == 0 {
                    inside.push((start, u));
                }
            }
        }
        inside
    }
}

/// The closed polygon of an SVG outline of absolute `M`, `L` and `C` commands, in the 100-unit image.
fn polygon(outline: &str) -> Vec<(f64, f64)> {
    let mut points: Vec<(f64, f64)> = Vec::new();
    for command in outline.trim_end_matches('Z').split(['M', 'L', 'C']) {
        let numbers: Vec<f64> = command.split_whitespace().filter_map(|number| number.parse().ok()).collect();
        let pairs: Vec<(f64, f64)> = numbers.as_chunks::<2>().0.iter().map(|&[x, y]| (x, y)).collect();
        match (points.last().copied(), pairs.as_slice()) {
            (Some(a), &[b, c, d]) => points.extend((1..=CURVE_STEPS).map(|step| {
                let t = f64::from(step) / f64::from(CURVE_STEPS);
                let along = |p: [f64; 4]| {
                    let u = 1.0 - t;
                    u * u * u * p[0] + 3.0 * u * u * t * p[1] + 3.0 * u * t * t * p[2] + t * t * t * p[3]
                };
                (along([a.0, b.0, c.0, d.0]), along([a.1, b.1, c.1, d.1]))
            })),
            (_, rest) => points.extend(rest),
        }
    }
    points.into_iter().map(|(x, y)| ((OUTLINE_AT.0 + x * OUTLINE_SCALE) * K, (OUTLINE_AT.1 + y * OUTLINE_SCALE) * K)).collect()
}

/// Render the mark with `glyph`'s badge as a `size × size` RGBA buffer (row-major, top to bottom,
/// straight alpha). `size` is clamped to 1..=256.
pub fn render_tray_icon(glyph: TrayGlyph, size: u32, style: TrayStyle) -> Vec<u8> {
    let size = size.clamp(1, 256);
    let stroke = Stroke::new();
    let scale = 100.0 / f64::from(size);
    let step = 1.0 / f64::from(SUBSAMPLES);
    let total = SUBSAMPLES * SUBSAMPLES;
    let mut out = Vec::with_capacity((size * size * 4) as usize);
    for y in 0..size {
        let rows: Vec<(f64, Vec<(f64, f64)>)> = (0..SUBSAMPLES)
            .map(|j| {
                let v = (f64::from(y) + (f64::from(j) + 0.5) * step) * scale;
                (v, stroke.row(v))
            })
            .collect();
        for x in 0..size {
            let mut painted = 0u32;
            let mut sum = [0u32; 3];
            for (v, inside) in &rows {
                for i in 0..SUBSAMPLES {
                    let u = (f64::from(x) + (f64::from(i) + 0.5) * step) * scale;
                    let on_stroke = inside.iter().any(|&(from, to)| (from..to).contains(&u));
                    let rgb = match style {
                        TrayStyle::Color => paint_colour(u, *v, glyph, on_stroke),
                        TrayStyle::Template => paint_template(u, *v, glyph, on_stroke),
                    };
                    if let Some(rgb) = rgb {
                        painted += 1;
                        for (acc, channel) in sum.iter_mut().zip(rgb) {
                            *acc += u32::from(channel);
                        }
                    }
                }
            }
            // The painted samples' average colour at their share of the pixel (all zero where
            // nothing was painted).
            for acc in sum {
                out.push((acc + painted / 2).checked_div(painted).and_then(|c| u8::try_from(c).ok()).unwrap_or(0));
            }
            out.push(u8::try_from((painted * 255 + total / 2) / total).unwrap_or(u8::MAX));
        }
    }
    out
}

/// Top to bottom: the badge and its white gap, the stroke, the square.
fn paint_colour(u: f64, v: f64, glyph: TrayGlyph, on_stroke: bool) -> Option<[u8; 3]> {
    if !in_rounded_square(u, v) {
        return None;
    }
    if glyph != TrayGlyph::Idle {
        let d = distance(u, v, BADGE_CENTRE);
        if d <= BADGE_RADIUS {
            return Some(if glyph == TrayGlyph::Listening { LISTENING_RGB } else { PROCESSING_RGB });
        }
        if d <= BADGE_GAP_RADIUS {
            return Some(WHITE);
        }
    }
    Some(if on_stroke { INK } else { WHITE })
}

/// Top to bottom: the badge (a disc, or a ring while processing) and the gap cut around it, the
/// stroke.
fn paint_template(u: f64, v: f64, glyph: TrayGlyph, on_stroke: bool) -> Option<[u8; 3]> {
    if glyph != TrayGlyph::Idle {
        let d = distance(u, v, TEMPLATE_BADGE_CENTRE);
        if d <= TEMPLATE_BADGE_RADIUS {
            let hole = glyph == TrayGlyph::Processing && d < TEMPLATE_BADGE_HOLE_RADIUS;
            return (!hole).then_some(INK);
        }
        if d <= TEMPLATE_BADGE_GAP_RADIUS {
            return None;
        }
    }
    on_stroke.then_some(INK)
}

fn distance(u: f64, v: f64, (cu, cv): (f64, f64)) -> f64 {
    ((u - cu).powi(2) + (v - cv).powi(2)).sqrt()
}

fn in_rounded_square(u: f64, v: f64) -> bool {
    if !(0.0..=100.0).contains(&u) || !(0.0..=100.0).contains(&v) {
        return false;
    }
    // Distance past the straight edges into a corner's square, per axis.
    let dx = (SQUARE_RADIUS - u).max(u - (100.0 - SQUARE_RADIUS)).max(0.0);
    let dy = (SQUARE_RADIUS - v).max(v - (100.0 - SQUARE_RADIUS)).max(0.0);
    dx * dx + dy * dy <= SQUARE_RADIUS * SQUARE_RADIUS
}

pub use crate::locale::Language as TrayLocale;

/// The tray menu's entries, in menu order; a separator goes before [`TrayAction::Quit`].
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum TrayAction {
    /// Bring the main window to the front.
    Open,
    /// 复制上一条结果 (docs/dictation.md §28): the newest result onto the clipboard, without the
    /// main window; greyed out until there is one.
    CopyLast,
    /// The main window with the settings dialog.
    Settings,
    /// The main window with the update dialog; only in a build that has an update source.
    CheckUpdate,
    /// The main window with the feedback dialog.
    Feedback,
    /// Quit Voltip.
    Quit,
}

impl TrayAction {
    /// Every entry, in menu order.
    pub const ALL: [Self; 6] = [Self::Open, Self::CopyLast, Self::Settings, Self::CheckUpdate, Self::Feedback, Self::Quit];

    /// The menu item id.
    pub const fn id(self) -> &'static str {
        match self {
            Self::Open => "tray-open",
            Self::CopyLast => "tray-copy-last",
            Self::Settings => "tray-settings",
            Self::CheckUpdate => "tray-check-update",
            Self::Feedback => "tray-feedback",
            Self::Quit => "tray-quit",
        }
    }

    /// The entry a menu event names; `None` for ids that are not the tray's (the handler sees
    /// every menu event of the app).
    pub fn from_id(id: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|action| action.id() == id)
    }

    /// The label in `locale`, worded like the UI (`docs/frontend.md` §6.4: one language per
    /// locale).
    pub const fn label(self, locale: TrayLocale) -> &'static str {
        let text = locale.native();
        match self {
            Self::Open => text.open,
            Self::CopyLast => text.copy_last,
            Self::Settings => text.settings,
            Self::CheckUpdate => text.check_update,
            Self::Feedback => text.feedback,
            Self::Quit => text.quit,
        }
    }

    /// What the main window's webview does once the window is up (the `voltip://tray` event's
    /// `action`); `None` when showing the window is all there is.
    pub const fn webview_action(self) -> Option<&'static str> {
        match self {
            Self::Settings => Some("settings"),
            Self::CheckUpdate => Some("update"),
            Self::Feedback => Some("feedback"),
            Self::Open | Self::CopyLast | Self::Quit => None,
        }
    }

    /// Whether the entry brings the main window up: every one but 复制上一条结果 and 退出.
    pub const fn opens_window(self) -> bool {
        !matches!(self, Self::CopyLast | Self::Quit)
    }

    /// Whether the entry belongs in the menu of a build that can (`updater`) or cannot update.
    pub const fn shown(self, updater: bool) -> bool {
        match self {
            Self::CheckUpdate => updater,
            Self::Open | Self::CopyLast | Self::Settings | Self::Feedback | Self::Quit => true,
        }
    }
}

/// The AI 润色 submenu (docs/dictation.md §21): the switch, then every preset (the built-in ones
/// in the menu's language, the custom ones by their own names), the one the settings name checked.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct TrayPolish {
    /// Whether the clean-up runs.
    pub enabled: bool,
    /// The presets, in the interface's order.
    pub presets: Vec<TrayPreset>,
}

/// One preset of [`TrayPolish`].
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TrayPreset {
    /// The preset's wire id: a built-in name or a custom preset's UUID.
    pub id: String,
    /// What the entry says.
    pub label: String,
    /// The preset the settings name.
    pub checked: bool,
}

/// The AI 润色 submenu's id.
pub const TRAY_POLISH_ID: &str = "tray-polish";
/// Its switch's id.
pub const TRAY_POLISH_TOGGLE_ID: &str = "tray-polish-toggle";
const TRAY_PRESET_PREFIX: &str = "tray-preset:";

/// The menu item id of the preset `id` names.
pub fn tray_preset_id(id: &str) -> String {
    format!("{TRAY_PRESET_PREFIX}{id}")
}

/// An entry of the AI 润色 submenu, as a menu event names it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TrayPolishAction<'a> {
    /// The switch.
    Toggle,
    /// A preset, by its wire id.
    Preset(&'a str),
}

impl<'a> TrayPolishAction<'a> {
    /// The entry a menu event names; `None` for ids that are not the submenu's.
    pub fn from_id(id: &'a str) -> Option<Self> {
        if id == TRAY_POLISH_TOGGLE_ID {
            return Some(Self::Toggle);
        }
        id.strip_prefix(TRAY_PRESET_PREFIX).filter(|preset| !preset.is_empty()).map(Self::Preset)
    }
}

/// The submenu's label.
pub const fn polish_menu_label(locale: TrayLocale) -> &'static str {
    locale.native().polish
}

/// The switch's label (checked while the clean-up runs).
pub const fn polish_toggle_label(locale: TrayLocale) -> &'static str {
    locale.native().polish_toggle
}

/// Presets share the names in the interface dictionary.
pub fn builtin_preset_label(id: &str, locale: TrayLocale) -> Option<&'static str> {
    locale.preset_name(id)
}

/// The tray tooltip, including the phase while one is in flight.
pub const fn tray_tooltip(glyph: TrayGlyph, locale: TrayLocale) -> &'static str {
    match glyph {
        TrayGlyph::Idle => "Voltip",
        TrayGlyph::Listening => locale.native().listening,
        TrayGlyph::Processing => locale.native().processing,
    }
}

/// What closing the main window does.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum CloseAction {
    /// Hide it: Voltip keeps running (hotkey, tray, Dock), and the tray, the Dock or a second
    /// launch brings the window back.
    Hide,
    /// Keep a taskbar entry while no confirmed way to restore a hidden window exists.
    Minimize,
    /// Quit Voltip. Letting the window close without quitting would leave the process running
    /// with nothing to bring the window back: the prewarmed pill window keeps the event loop alive.
    Quit,
}

/// The old behaviour when the user hasn't chosen a close action on this device.
pub const fn main_window_close(os: HostOs, tray_installed: bool) -> CloseAction {
    match os {
        HostOs::Macos => CloseAction::Hide,
        HostOs::Windows if tray_installed => CloseAction::Hide,
        HostOs::Windows | HostOs::Linux | HostOs::Other => CloseAction::Quit,
    }
}

/// A way back to the running instance, independent of global shortcut availability.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Recovery {
    /// The desktop has a tray host displaying this application's item.
    Tray,
    /// The desktop has a launcher for this executable and the instance owns its session name.
    Launcher,
    /// Keep the window reachable.
    #[default]
    None,
}

impl Recovery {
    /// Users with no icon must know how to get back before the window disappears.
    pub const fn can_hide(self, confirmed: bool) -> bool {
        matches!(self, Self::Tray) || (confirmed && matches!(self, Self::Launcher))
    }
}

/// Only the main window's close gesture uses this policy. Explicit exit bypasses it.
pub const fn close_with_preference(os: HostOs, background: Option<bool>, recovery: Recovery, confirmed: bool) -> CloseAction {
    match (os, background) {
        (HostOs::Windows | HostOs::Linux, Some(false)) => CloseAction::Quit,
        (HostOs::Windows | HostOs::Linux, Some(true)) if recovery.can_hide(confirmed) => CloseAction::Hide,
        (HostOs::Windows | HostOs::Linux, Some(true)) => CloseAction::Minimize,
        _ => main_window_close(os, matches!(recovery, Recovery::Tray)),
    }
}

/// Rebuilds a tray menu in the order the rebuilds read their state. A menu choice forces a rebuild
/// (a clicked check item toggles itself, and the menu must show what was saved), and the settings
/// event the choice causes triggers another; the two run at the same time. Reading the state,
/// comparing it with the menu shown, building and installing the new menu all happen under one
/// lock, so the menu installed last is built from the newest state. (CI 2026-09-29, the macOS tray
/// smoke: the forced rebuild had read the state before AI 润色 was switched back on and installed
/// its menu 37 µs after the one built from the new state; the menu showed the switch off.)
#[derive(Debug)]
pub struct MenuSync<M> {
    shown: std::sync::Mutex<M>,
}

impl<M: Clone + PartialEq> MenuSync<M> {
    /// `initial`: the model of the menu the tray was created with.
    pub fn new(initial: M) -> Self {
        Self { shown: std::sync::Mutex::new(initial) }
    }

    /// Rebuild when the model `read` returns differs from the one shown, or always with `force`.
    /// `read` gets the model shown (for what it does not read itself); `install` builds and installs
    /// the menu. Both run under the lock. `Ok(true)`: a menu was installed. After an error the model
    /// shown stays as it was, so the next rebuild tries again.
    pub fn sync<E>(&self, force: bool, read: impl FnOnce(&M) -> M, install: impl FnOnce(&M) -> Result<(), E>) -> Result<bool, E> {
        let mut shown = self.shown.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        let next = read(&shown);
        if !force && *shown == next {
            return Ok(false);
        }
        install(&next)?;
        *shown = next;
        Ok(true)
    }
}

/// Holds changes of the tray back while its menu is open (macOS). The open menu is tracked in a loop
/// of its own on the main thread, in which the app's other work goes on, and tray-icon keeps the tray
/// borrowed until it closes: a change of the icon, the tooltip or the menu made in there ends the app
/// ("RefCell already borrowed"). A change offered meanwhile waits, and they are made in their order
/// once the menu has closed. Everything here is called on the main thread.
#[derive(Debug)]
pub struct HeldChanges<C> {
    held: std::sync::Mutex<Held<C>>,
}

#[derive(Debug)]
struct Held<C> {
    /// How many times over the menu is being shown: an opening can come while it is open.
    open: u32,
    waiting: Vec<C>,
}

impl<C> Default for HeldChanges<C> {
    fn default() -> Self {
        Self { held: std::sync::Mutex::new(Held { open: 0, waiting: Vec::new() }) }
    }
}

impl<C> HeldChanges<C> {
    fn lock(&self) -> std::sync::MutexGuard<'_, Held<C>> {
        self.held.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// `change` back when it can be made now; none when it waits for the menu to close.
    #[must_use]
    pub fn offer(&self, change: C) -> Option<C> {
        let mut held = self.lock();
        if held.open == 0 {
            return Some(change);
        }
        held.waiting.push(change);
        None
    }

    /// The menu is about to open.
    pub fn opened(&self) {
        self.lock().open += 1;
    }

    /// The menu has closed: what waited for that, to be made now.
    #[must_use]
    pub fn closed(&self) -> Vec<C> {
        let mut held = self.lock();
        held.open = held.open.saturating_sub(1);
        if held.open == 0 { std::mem::take(&mut held.waiting) } else { Vec::new() }
    }
}

/// Tells a single left click on the menu bar item from a double click (user request 2026-09-30:
/// a double click opens the main window). macOS reports clicks only (tray-icon's `DoubleClick` is
/// Windows-only), so a first click waits for the system's double-click interval: a second click
/// within it opens the window, otherwise the menu opens when the wait ends. Times are milliseconds
/// on any monotonic clock the caller keeps.
#[derive(Debug, Default)]
pub struct ClickSeries {
    /// The click that waits, and the generation its timer was armed with.
    pending: Option<(u64, u64)>,
    generation: u64,
}

/// What a click asks the shell to do.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ClickStep {
    /// Arm a timer of `after_ms`; when it fires, call [`ClickSeries::expire`] with `generation`.
    Wait {
        /// Names this wait; a later click makes it stale.
        generation: u64,
        /// The double-click interval.
        after_ms: u64,
    },
    /// The second click of a double click: open the main window (and no menu).
    OpenWindow,
}

impl ClickSeries {
    /// A left click (button up) at `now_ms`, with the system's double-click `interval_ms`.
    pub fn click(&mut self, now_ms: u64, interval_ms: u64) -> ClickStep {
        if let Some((at, _)) = self.pending.take()
            && now_ms.saturating_sub(at) <= interval_ms
        {
            return ClickStep::OpenWindow;
        }
        self.generation += 1;
        self.pending = Some((now_ms, self.generation));
        ClickStep::Wait { generation: self.generation, after_ms: interval_ms }
    }

    /// The timer of `generation` fired: `true` when no second click came, so the menu opens. A
    /// timer a double click or a later click made stale answers `false`.
    pub fn expire(&mut self, generation: u64) -> bool {
        match self.pending {
            Some((_, waiting)) if waiting == generation => {
                self.pending = None;
                true
            }
            _ => false,
        }
    }

    /// Something else took the item (a right click opens the menu at once): the click that waits
    /// opens nothing, and it does not pair with the next one.
    pub fn cancel(&mut self) {
        self.pending = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SIZES: [u32; 5] = [16, 20, 24, 32, 36];

    #[test]
    fn regression_a_change_of_the_tray_waits_until_its_menu_has_closed() {
        // CI's Mac of 2026-12-25: a preset chosen, the menu opened again, and the menu built from the
        // choice installed while it was open: "RefCell already borrowed", and the app ended. The tray
        // here refuses a change the way tray-icon does.
        use std::cell::RefCell;
        let tray = RefCell::new(vec!["menu 1"]);
        let held = HeldChanges::default();
        let change = |change: &'static str| {
            if let Some(change) = held.offer(change) {
                tray.borrow_mut().push(change);
            }
        };
        change("icon 1");
        held.opened();
        {
            let _shown = tray.borrow();
            change("menu 2");
            // A press while it is open opens it over again.
            held.opened();
            change("icon 2");
            assert!(held.closed().is_empty(), "it is still open");
            change("menu 3");
        }
        assert_eq!(*tray.borrow(), ["menu 1", "icon 1"]);
        tray.borrow_mut().extend(held.closed());
        assert_eq!(*tray.borrow(), ["menu 1", "icon 1", "menu 2", "icon 2", "menu 3"], "in the order they came");
        change("icon 3");
        assert_eq!(tray.borrow().last(), Some(&"icon 3"), "at once again");
        assert!(held.closed().is_empty(), "nothing is made twice");
    }

    #[test]
    fn regression_a_rebuild_that_read_the_state_earlier_never_installs_over_a_newer_one() {
        // CI 2026-09-29 (run 36601783515, the macOS tray smoke): AI 润色 switched back on, the
        // rebuild the choice forced had read the state before the change and installed its menu
        // after the one the settings event built from the new state.
        use std::sync::atomic::{AtomicU32, Ordering};
        use std::sync::{Arc, Mutex, mpsc};
        use std::time::Duration;
        let menu = Arc::new(MenuSync::new(0u32));
        let state = Arc::new(AtomicU32::new(1));
        let installed = Arc::new(Mutex::new(Vec::new()));
        let (read_tx, read_rx) = mpsc::channel();
        let (go_tx, go_rx) = mpsc::channel::<()>();
        // The forced rebuild reads the state before the change, then is slow to install: it waits
        // for the event's rebuild, or 500 ms when that one is (rightly) held back by the lock.
        let forced = {
            let (menu, state, installed) = (menu.clone(), state.clone(), installed.clone());
            std::thread::spawn(move || {
                menu.sync(
                    true,
                    |_| {
                        let read = state.load(Ordering::SeqCst);
                        read_tx.send(()).unwrap();
                        read
                    },
                    |next| {
                        let _ = go_rx.recv_timeout(Duration::from_millis(500));
                        installed.lock().unwrap().push(*next);
                        Ok::<(), ()>(())
                    },
                )
            })
        };
        read_rx.recv().unwrap();
        state.store(2, Ordering::SeqCst);
        let event = {
            let (menu, state, installed) = (menu.clone(), state.clone(), installed.clone());
            std::thread::spawn(move || {
                menu.sync(
                    false,
                    |_| state.load(Ordering::SeqCst),
                    |next| {
                        installed.lock().unwrap().push(*next);
                        Ok::<(), ()>(())
                    },
                )
            })
        };
        assert_eq!(event.join().unwrap(), Ok(true));
        go_tx.send(()).ok();
        assert_eq!(forced.join().unwrap(), Ok(true));
        assert_eq!(*installed.lock().unwrap(), vec![1, 2], "the menu installed last shows the newest state");
    }

    #[test]
    fn menu_sync_rebuilds_on_change_or_when_forced_and_retries_after_an_error() {
        let menu = MenuSync::new(1u32);
        let mut installs = 0;
        let mut count = |_: &u32| {
            installs += 1;
            Ok::<(), ()>(())
        };
        assert_eq!(menu.sync(false, |_| 1, &mut count), Ok(false), "unchanged: nothing to do");
        assert_eq!(menu.sync(true, |_| 1, &mut count), Ok(true), "forced");
        assert_eq!(menu.sync(false, |shown| shown + 1, &mut count), Ok(true), "changed");
        assert_eq!(installs, 2);
        // A failed install keeps the old model, so the same state is tried again.
        assert_eq!(menu.sync(false, |_| 3, |_| Err("no menu")), Err("no menu"));
        assert_eq!(menu.sync(false, |_| 3, |_| Ok::<(), &str>(())), Ok(true));
        assert_eq!(menu.sync(false, |shown| *shown, |_| Ok::<(), ()>(())), Ok(false));
    }

    fn pixel(buf: &[u8], size: u32, x: u32, y: u32) -> [u8; 4] {
        let i = ((y * size + x) * 4) as usize;
        [buf[i], buf[i + 1], buf[i + 2], buf[i + 3]]
    }

    /// The pixel under a point of the 100-unit image.
    fn at(buf: &[u8], size: u32, u: f64, v: f64) -> [u8; 4] {
        let to_px = |c: f64| ((c / 100.0 * f64::from(size)).floor() as u32).min(size - 1);
        pixel(buf, size, to_px(u), to_px(v))
    }

    /// Points of the 1024 canvas well inside the stroke: its start, the first bend, the bottom, the
    /// rise, the top of the loop, and where the loop crosses itself.
    const ON_STROKE: [(f64, f64); 6] = [(140.0, 530.0), (400.0, 370.0), (395.0, 760.0), (640.0, 570.0), (760.0, 210.0), (720.0, 425.0)];
    /// Points it goes around: above it, inside the bend, the hole of the loop, the right edge.
    const OFF_STROKE: [(f64, f64); 5] = [(512.0, 90.0), (270.0, 560.0), (520.0, 560.0), (707.0, 330.0), (980.0, 512.0)];

    /// A point of the 1024 canvas in the 100-unit image.
    fn on_canvas((x, y): (f64, f64)) -> (f64, f64) {
        (x * K, y * K)
    }

    #[test]
    fn the_stroke_is_filled_where_it_crosses_itself_and_open_in_its_loop() {
        let stroke = Stroke::new();
        let inside = |(u, v): (f64, f64)| stroke.row(v).iter().any(|&(from, to)| (from..to).contains(&u));
        for point in ON_STROKE {
            assert!(inside(on_canvas(point)), "{point:?} is on the stroke");
        }
        for point in OFF_STROKE {
            assert!(!inside(on_canvas(point)), "{point:?} is beside it");
        }
        // The mark's own extent on the canvas, in canvas pixels.
        let points = stroke.0.iter().flatten();
        let (left, right) = points.clone().fold((f64::MAX, f64::MIN), |(l, r), p| (l.min(p.0 / K), r.max(p.0 / K)));
        let (top, bottom) = points.fold((f64::MAX, f64::MIN), |(t, b), p| (t.min(p.1 / K), b.max(p.1 / K)));
        assert_eq!([left, right, top, bottom].map(f64::round), [108.0, 932.0, 176.0, 831.0]);
    }

    #[test]
    fn glyphs_follow_the_phase_name() {
        assert_eq!(TrayGlyph::from_phase_name("listening"), TrayGlyph::Listening);
        assert_eq!(TrayGlyph::from_phase_name("processing"), TrayGlyph::Processing);
        for idle in ["idle", "done", "failed", "cancelled", "", "something_new"] {
            assert_eq!(TrayGlyph::from_phase_name(idle), TrayGlyph::Idle, "{idle}");
        }
    }

    /// Regression (user report 2026-09-28): the Windows tray showed a blue ring instead of the
    /// logo. The colour icon is the mark: a black stroke on a white tile, transparent only outside
    /// the rounded corners.
    #[test]
    fn the_colour_icon_is_the_logo() {
        for size in SIZES {
            let idle = render_tray_icon(TrayGlyph::Idle, size, TrayStyle::Color);
            assert_eq!(idle.len(), (size * size * 4) as usize);
            assert_eq!(pixel(&idle, size, 0, 0)[3], 0, "{size}: the rounded corner is transparent");
            assert_eq!(pixel(&idle, size, size - 1, size - 1)[3], 0, "{size}");
            assert_eq!(at(&idle, size, 50.0, 7.0), [255, 255, 255, 255], "{size}: the tile");
            // One colour each, and greys only where the stroke's edge crosses a pixel.
            let pixels = &idle.as_chunks::<4>().0;
            assert!(pixels.iter().all(|p| p[0] == p[1] && p[1] == p[2]), "{size}: no colour in it");
            let of = |rgb: [u8; 3]| pixels.iter().filter(|p| p[3] == 255 && p[..3] == rgb).count() as f64 / f64::from(size * size);
            assert!(of(WHITE) > 0.5, "{size}: {} white", of(WHITE));
            assert!(of(INK) > 0.06, "{size}: {} black", of(INK));
        }
        // From 32 px the stroke is wide enough to cover whole pixels all along.
        for size in [32, 36, 48, 64, 256] {
            let idle = render_tray_icon(TrayGlyph::Idle, size, TrayStyle::Color);
            for point in ON_STROKE {
                let (u, v) = on_canvas(point);
                let p = at(&idle, size, u, v);
                assert!(p[3] == 255 && p[0] < 96, "{size}: {point:?} {p:?}");
            }
            for point in OFF_STROKE {
                let (u, v) = on_canvas(point);
                let p = at(&idle, size, u, v);
                assert!(p[3] == 255 && p[0] > 160, "{size}: {point:?} {p:?}");
            }
        }
    }

    #[test]
    fn the_colour_badge_shows_the_phase_in_the_corner() {
        for size in SIZES {
            let idle = render_tray_icon(TrayGlyph::Idle, size, TrayStyle::Color);
            let listening = render_tray_icon(TrayGlyph::Listening, size, TrayStyle::Color);
            let processing = render_tray_icon(TrayGlyph::Processing, size, TrayStyle::Color);
            let (cu, cv) = BADGE_CENTRE;
            // Idle, the corner is the plain tile.
            assert_eq!(at(&idle, size, cu, cv), [255, 255, 255, 255], "{size}");
            assert_eq!(at(&listening, size, cu, cv), [LISTENING_RGB[0], LISTENING_RGB[1], LISTENING_RGB[2], 255], "{size}");
            assert_eq!(at(&processing, size, cu, cv), [PROCESSING_RGB[0], PROCESSING_RGB[1], PROCESSING_RGB[2], 255], "{size}");
            // Outside the badge and its gap nothing changes: the stroke stays whole but for its
            // lower right side, which the gap touches.
            for y in 0..size {
                for x in 0..size {
                    let at = |c: u32| (f64::from(c) + 0.5) * 100.0 / f64::from(size);
                    if distance(at(x), at(y), BADGE_CENTRE) > BADGE_GAP_RADIUS + 100.0 / f64::from(size) {
                        assert_eq!(pixel(&listening, size, x, y), pixel(&idle, size, x, y), "{size}: ({x}, {y})");
                        assert_eq!(pixel(&processing, size, x, y), pixel(&idle, size, x, y), "{size}: ({x}, {y})");
                    }
                }
            }
        }
    }

    #[test]
    fn the_template_is_the_stroke_alone_in_ink() {
        for size in SIZES {
            let idle = render_tray_icon(TrayGlyph::Idle, size, TrayStyle::Template);
            // Only alpha counts in a template: every pixel is ink or transparent.
            assert!(idle.as_chunks::<4>().0.iter().all(|p| p[..3] == INK || p[3] == 0), "{size}");
            // It covers what the stroke covers on the tile, and there is no tile.
            let colour = render_tray_icon(TrayGlyph::Idle, size, TrayStyle::Color);
            for (template, whole) in idle.as_chunks::<4>().0.iter().zip(colour.as_chunks::<4>().0) {
                assert!(whole[3] < 255 || template[3].abs_diff(255 - whole[0]) <= 1, "{size}: {template:?} {whole:?}");
            }
            for (u, v) in [(50.0, 7.0), (3.0, 97.0), (97.0, 97.0)] {
                assert_eq!(at(&idle, size, u, v)[3], 0, "{size}: ({u}, {v})");
            }
            // As wide as the menu bar's other items: the stroke spans four fifths of the image.
            let columns: Vec<u32> = (0..size).filter(|&x| (0..size).any(|y| pixel(&idle, size, x, y)[3] > 0)).collect();
            let (left, right) = (columns[0], columns[columns.len() - 1]);
            assert!(f64::from(right - left + 1) >= 0.78 * f64::from(size), "{size}: the mark spans {left}..={right}");
            let listening = render_tray_icon(TrayGlyph::Listening, size, TrayStyle::Template);
            let processing = render_tray_icon(TrayGlyph::Processing, size, TrayStyle::Template);
            let (cu, cv) = TEMPLATE_BADGE_CENTRE;
            assert_eq!(at(&listening, size, cu, cv)[3], 255, "{size}: filled badge");
            if size >= 32 {
                assert_eq!(at(&listening, size, cu, cv - 20.0)[3], 0, "{size}: the gap above the badge");
                assert_eq!(at(&processing, size, cu, cv)[3], 0, "{size}: the ring's hole");
                let ring = (TEMPLATE_BADGE_RADIUS + TEMPLATE_BADGE_HOLE_RADIUS) / 2.0;
                assert_eq!(at(&processing, size, cu, cv - ring)[3], 255, "{size}: the ring");
            }
        }
    }

    #[test]
    fn edges_are_anti_aliased() {
        let icon = render_tray_icon(TrayGlyph::Idle, 32, TrayStyle::Template);
        assert!(icon.as_chunks::<4>().0.iter().any(|p| p[3] > 0 && p[3] < 255), "partial coverage along the stroke");
    }

    #[test]
    fn sizes_are_clamped() {
        for size in [0, 1, 2, 3] {
            let buf = render_tray_icon(TrayGlyph::Processing, size, TrayStyle::Color);
            assert_eq!(buf.len(), (size.max(1) * size.max(1) * 4) as usize);
        }
        assert_eq!(render_tray_icon(TrayGlyph::Idle, 10_000, TrayStyle::Color).len(), 256 * 256 * 4);
        assert_eq!(tray_icon_size(HostOs::Macos, Some(16)), MACOS_TRAY_ICON_SIZE);
        assert_eq!(tray_icon_size(HostOs::Windows, None), WINDOWS_TRAY_ICON_SIZE);
        assert_eq!(tray_icon_size(HostOs::Windows, Some(20)), 20);
        assert_eq!(tray_icon_size(HostOs::Windows, Some(4)), 16);
        assert_eq!(tray_icon_size(HostOs::Windows, Some(512)), 64);
        assert_eq!(TrayStyle::for_host(HostOs::Macos), TrayStyle::Template);
        assert_eq!(TrayStyle::for_host(HostOs::Windows), TrayStyle::Color);
    }

    /// Regression (user report 2026-09-28): the tray had no menu, so there was no way to quit.
    #[test]
    fn the_menu_opens_the_window_settings_updates_and_quits() {
        assert_eq!(TrayAction::ALL.map(TrayAction::id), ["tray-open", "tray-copy-last", "tray-settings", "tray-check-update", "tray-feedback", "tray-quit"]);
        for action in TrayAction::ALL {
            assert_eq!(TrayAction::from_id(action.id()), Some(action));
            assert!(action.label(TrayLocale::ZhCn).chars().any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c)), "{action:?}");
            assert!(action.label(TrayLocale::En).is_ascii() || action.label(TrayLocale::En).ends_with('…'), "{action:?}");
            assert!(!action.label(TrayLocale::En).chars().any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c)), "{action:?}: no CJK in English");
        }
        assert_eq!(TrayAction::from_id("quit"), None, "only the tray's own ids");
        assert_eq!(TrayAction::Quit.label(TrayLocale::ZhCn), "退出 Voltip");
        assert_eq!(TrayAction::Open.label(TrayLocale::En), "Open Voltip");
        assert!(TrayAction::ALL.iter().all(|a| a.shown(true)));
        assert!(!TrayAction::CheckUpdate.shown(false));
        assert!(TrayAction::Quit.shown(false), "quit is always there");
        assert_eq!(TrayAction::Settings.webview_action(), Some("settings"));
        assert_eq!(TrayAction::CheckUpdate.webview_action(), Some("update"));
        assert_eq!(TrayAction::Feedback.webview_action(), Some("feedback"));
        assert!(TrayAction::Feedback.shown(false), "feedback is always there");
        assert_eq!(TrayAction::Open.webview_action(), None);
        assert_eq!(TrayAction::Quit.webview_action(), None);
    }

    /// docs/dictation.md §28 (D12): 复制上一条结果 sits under 打开 Voltip, in every build, and
    /// copies without bringing up the main window.
    #[test]
    fn the_menu_copies_the_last_result_without_the_window() {
        assert_eq!(TrayAction::ALL[1], TrayAction::CopyLast);
        assert_eq!(TrayAction::CopyLast.id(), "tray-copy-last");
        assert_eq!(TrayAction::CopyLast.label(TrayLocale::ZhCn), "复制上一条结果");
        assert_eq!(TrayAction::CopyLast.label(TrayLocale::En), "Copy Last Result");
        assert!(TrayAction::CopyLast.shown(false) && TrayAction::CopyLast.shown(true));
        assert_eq!(TrayAction::CopyLast.webview_action(), None);
        assert!(!TrayAction::CopyLast.opens_window());
        assert!(!TrayAction::Quit.opens_window());
        assert!([TrayAction::Open, TrayAction::Settings, TrayAction::CheckUpdate, TrayAction::Feedback].into_iter().all(TrayAction::opens_window));
    }

    // PR #301: masking GetUserDefaultUILanguage down to the primary language lost the region.
    #[test]
    fn regression_windows_display_language_preserves_traditional_chinese() {
        for id in [0x0404, 0x0c04, 0x1404, 0x7c04] {
            assert_eq!(TrayLocale::for_windows_language_id(id), TrayLocale::ZhTw, "{id:x}");
        }
        for id in [0x0804, 0x1004, 0x0004, 0x7804] {
            assert_eq!(TrayLocale::for_windows_language_id(id), TrayLocale::ZhCn, "{id:x}");
        }
        assert_eq!(TrayLocale::for_windows_language_id(0x0409), TrayLocale::En);
    }

    // PR #301: substring matching picked regions in extensions and overrode explicit Hans.
    #[test]
    fn regression_tray_uses_the_chinese_script_then_region() {
        assert_eq!(TrayLocale::from_tag("zh-TW"), Some(TrayLocale::ZhTw));
        for (language, locale) in [
            ("zh-Hans-HK", TrayLocale::ZhCn),
            ("zh-Hant-CN", TrayLocale::ZhTw),
            ("zh_TW.UTF-8", TrayLocale::ZhTw),
            (" zh-MO ", TrayLocale::ZhTw),
            ("zh-HK", TrayLocale::ZhTw),
            ("zh-CN-x-tw", TrayLocale::ZhCn),
            ("zh-SG", TrayLocale::ZhCn),
            ("en-TW", TrayLocale::En),
        ] {
            assert_eq!(TrayLocale::for_language(language), locale, "{language}");
        }
    }

    #[test]
    fn the_menu_speaks_the_ui_language() {
        assert_eq!(TrayLocale::from_tag("zh-CN"), Some(TrayLocale::ZhCn));
        assert_eq!(TrayLocale::from_tag("en"), Some(TrayLocale::En));
        assert_eq!(TrayLocale::from_tag("not-a-locale"), None);
        for (language, locale) in [
            ("zh-CN", TrayLocale::ZhCn),
            ("zh-Hans-CN", TrayLocale::ZhCn),
            ("ZH-TW", TrayLocale::ZhTw),
            ("en-US", TrayLocale::En),
            ("und", TrayLocale::En),
            ("", TrayLocale::En),
        ] {
            assert_eq!(TrayLocale::for_language(language), locale, "{language}");
        }
        assert_eq!(TrayLocale::default(), TrayLocale::ZhCn);
        assert_eq!(tray_tooltip(TrayGlyph::Idle, TrayLocale::En), "Voltip");
        assert_eq!(tray_tooltip(TrayGlyph::Listening, TrayLocale::ZhCn), "Voltip · 正在听写");
        assert_eq!(tray_tooltip(TrayGlyph::Processing, TrayLocale::En), "Voltip · Processing");
    }

    /// Regression (user report 2026-09-28): closing the window destroyed it while the prewarmed
    /// pill window kept the process alive, so the tray (and a second launch) had nothing to show.
    #[test]
    fn the_polish_submenu_names_its_entries_and_reads_them_back() {
        assert_eq!(TrayPolishAction::from_id(TRAY_POLISH_TOGGLE_ID), Some(TrayPolishAction::Toggle));
        assert_eq!(TrayPolishAction::from_id(&tray_preset_id("notes")), Some(TrayPolishAction::Preset("notes")));
        let custom = "7e57ab1e-0b0e-4c0d-9e5e-7e57ab1e0b0e";
        assert_eq!(TrayPolishAction::from_id(&tray_preset_id(custom)), Some(TrayPolishAction::Preset(custom)));
        for other in ["tray-preset:", "tray-quit", TRAY_POLISH_ID, "preset:notes"] {
            assert_eq!(TrayPolishAction::from_id(other), None, "{other}");
        }
        assert_eq!((polish_menu_label(TrayLocale::ZhCn), polish_menu_label(TrayLocale::En)), ("AI 润色", "AI Polish"));
        assert_eq!(polish_toggle_label(TrayLocale::En), "Enable AI Polish");
        for id in ["proofread", "prompt", "notes", "formal", "chat", "translate", "punctuation"] {
            let zh = builtin_preset_label(id, TrayLocale::ZhCn).unwrap();
            let en = builtin_preset_label(id, TrayLocale::En).unwrap();
            assert!(zh.chars().any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c)), "{id}: {zh}");
            assert!(!en.chars().any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c)), "{id}: no CJK in English");
        }
        assert_eq!(builtin_preset_label("default", TrayLocale::ZhCn), None);
    }

    #[test]
    fn regression_linux_close_can_keep_dictating_without_losing_the_window() {
        // Linux 0.3.3 feedback 4398c645: closing the main window always ended the process.
        // Existing installs keep their old choice until the owner opts in.
        use CloseAction::{Hide, Minimize, Quit};
        use Recovery::{Launcher, None as Missing, Tray};
        for (os, preference, recovery, confirmed, want) in [
            (HostOs::Linux, None, Tray, false, Quit),
            (HostOs::Linux, Some(true), Tray, false, Hide),
            (HostOs::Linux, Some(true), Launcher, true, Hide),
            (HostOs::Linux, Some(true), Launcher, false, Minimize),
            (HostOs::Linux, Some(true), Missing, true, Minimize),
            (HostOs::Linux, Some(false), Tray, true, Quit),
            (HostOs::Windows, None, Tray, false, Hide),
            (HostOs::Windows, None, Missing, false, Quit),
            (HostOs::Windows, Some(false), Tray, true, Quit),
            (HostOs::Windows, Some(true), Missing, false, Minimize),
            (HostOs::Macos, Some(false), Missing, false, Hide),
            (HostOs::Other, Some(true), Missing, true, Quit),
        ] {
            assert_eq!(close_with_preference(os, preference, recovery, confirmed), want);
        }
    }

    #[test]
    fn closing_the_main_window_hides_it_where_something_brings_it_back() {
        let table = [
            (HostOs::Macos, true, CloseAction::Hide),
            (HostOs::Macos, false, CloseAction::Hide),
            (HostOs::Windows, true, CloseAction::Hide),
            (HostOs::Windows, false, CloseAction::Quit),
            (HostOs::Linux, false, CloseAction::Quit),
            (HostOs::Linux, true, CloseAction::Quit),
            (HostOs::Other, false, CloseAction::Quit),
        ];
        for (os, tray, action) in table {
            assert_eq!(main_window_close(os, tray), action, "{os:?} tray={tray}");
        }
    }

    #[test]
    fn a_click_alone_opens_the_menu_once_the_double_click_interval_has_passed() {
        let mut clicks = ClickSeries::default();
        let ClickStep::Wait { generation, after_ms } = clicks.click(1_000, 500) else { panic!("a first click waits") };
        assert_eq!(after_ms, 500);
        assert!(clicks.expire(generation), "no second click: the menu opens");
        assert!(!clicks.expire(generation), "a timer fires once");
    }

    #[test]
    fn a_second_click_within_the_interval_opens_the_window_and_the_first_timer_opens_nothing() {
        let mut clicks = ClickSeries::default();
        let ClickStep::Wait { generation, .. } = clicks.click(1_000, 500) else { panic!("waits") };
        assert_eq!(clicks.click(1_300, 500), ClickStep::OpenWindow);
        assert!(!clicks.expire(generation), "the double click took the wait: no menu");
        // Exactly the interval still counts as a double click.
        let ClickStep::Wait { .. } = clicks.click(5_000, 500) else { panic!("waits") };
        assert_eq!(clicks.click(5_500, 500), ClickStep::OpenWindow);
    }

    #[test]
    fn a_slow_second_click_starts_a_series_of_its_own_and_a_third_click_waits_again() {
        let mut clicks = ClickSeries::default();
        let ClickStep::Wait { generation: first, .. } = clicks.click(1_000, 500) else { panic!("waits") };
        // The timer ran late; the second click came after the interval: not a double click.
        let ClickStep::Wait { generation: second, .. } = clicks.click(1_600, 500) else { panic!("waits") };
        assert_ne!(first, second);
        assert!(!clicks.expire(first), "the stale timer opens nothing");
        assert!(clicks.expire(second), "the newest click's menu opens");
        // Click, click (window), click: the third click starts a new wait.
        let ClickStep::Wait { .. } = clicks.click(9_000, 500) else { panic!("waits") };
        assert_eq!(clicks.click(9_100, 500), ClickStep::OpenWindow);
        assert!(matches!(clicks.click(9_200, 500), ClickStep::Wait { .. }));
    }

    #[test]
    fn a_right_click_takes_the_waiting_click_so_its_timer_opens_no_second_menu() {
        let mut clicks = ClickSeries::default();
        let ClickStep::Wait { generation, .. } = clicks.click(1_000, 500) else { panic!("waits") };
        clicks.cancel();
        assert!(!clicks.expire(generation), "the right click's menu is the only one");
        assert!(matches!(clicks.click(1_200, 500), ClickStep::Wait { .. }), "and the next click starts afresh");
    }
}
