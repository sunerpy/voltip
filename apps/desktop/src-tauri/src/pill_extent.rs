//! How far the pill's window reaches (docs/dictation.md §39.10), apart from the window so that the
//! tests drive it. The window is 480 × [`OVERLAY_HEIGHT`] while it shows a pill
//! alone. A panel above or below the pill makes the page ask for a taller window: the pill stays
//! where it is, and the window grows away from it. The place that is saved, and every place worked
//! out from it, is always the pill's own ([`Spot::base`]), whatever the window's height. In
//! physical pixels, like `pill_drag.rs`; `overlay.rs` wires it to the window.

use serde::Serialize;
use voltip_core::OverlayPlacement;

use crate::overlay::OVERLAY_HEIGHT;
use crate::pill_drag::Rect;

/// The tallest the pill's window gets, in logical pixels.
pub const OVERLAY_MAX_HEIGHT: f64 = 460.0;

/// The side of the pill its window grows on.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Grows {
    /// Above the pill: the window's bottom edge stays.
    Up,
    /// Below it: the top edge stays.
    Down,
}

impl Grows {
    /// The side a pill put at `placement` has its room on.
    pub fn of(placement: OverlayPlacement) -> Self {
        match placement {
            OverlayPlacement::Top => Self::Down,
            OverlayPlacement::Bottom | OverlayPlacement::Off => Self::Up,
        }
    }

    const fn other(self) -> Self {
        match self {
            Self::Up => Self::Down,
            Self::Down => Self::Up,
        }
    }
}

/// The height of the pill's window and the side it grew on: the answer of `overlay_resize`, and the
/// payload of [`crate::overlay::OVERLAY_EXTENT_EVENT`].
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct PillExtent {
    /// Logical pixels.
    pub height: u32,
    /// Where the page's room is; the pill is at the other end.
    pub grows: Grows,
}

/// A height the page asks for, inside the window's limits; what is no number asks for the pill
/// alone.
pub fn wanted_height(height: f64) -> u32 {
    let height = if height.is_finite() { height } else { OVERLAY_HEIGHT };
    // 64–460: far inside u32.
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let height = height.clamp(OVERLAY_HEIGHT, OVERLAY_MAX_HEIGHT).ceil() as u32;
    height
}

/// A length in physical pixels on a monitor of `scale`.
pub fn physical(logical: f64, scale: f64) -> u32 {
    // A window's side: positive and far inside u32.
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let physical = (logical * scale).round().max(1.0) as u32;
    physical
}

/// Where the pill goes, and the room around it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Spot {
    /// The window with nothing but the pill.
    pub base: Rect,
    /// The work area of its monitor. `None` when the shell does not know where the window is (no
    /// monitor reported; a Wayland compositor places windows itself): it grows from its top-left.
    pub area: Option<Rect>,
    /// The monitor's scale.
    pub scale: f64,
    /// The side to grow on when both have the room.
    pub prefers: Grows,
}

impl Spot {
    /// The physical height there is for the window when it grows on `side`, the pill's included.
    fn room(&self, side: Grows) -> u32 {
        let Some(area) = self.area else { return if side == Grows::Down { u32::MAX } else { self.base.height } };
        let (top, bottom) = (i64::from(self.base.y), i64::from(self.base.y) + i64::from(self.base.height));
        let room = match side {
            Grows::Up => bottom - i64::from(area.y),
            Grows::Down => i64::from(area.y) + i64::from(area.height) - top,
        };
        u32::try_from(room).unwrap_or(0).max(self.base.height)
    }

    /// The side the window grows on: the preferred one if the tallest window fits there, else the
    /// other one if it fits there, else the one with more room. It does not depend on the height
    /// asked for, so a panel that gets taller never jumps to the pill's other side.
    pub fn grows(&self) -> Grows {
        let tallest = physical(OVERLAY_MAX_HEIGHT, self.scale);
        let (first, second) = (self.prefers, self.prefers.other());
        let (first_room, second_room) = (self.room(first), self.room(second));
        if first_room >= tallest || (second_room < tallest && first_room >= second_room) { first } else { second }
    }

    /// The window for `wanted` logical pixels: as tall as asked for, or as the work area leaves.
    pub fn extent(&self, wanted: u32) -> PillExtent {
        let grows = self.grows();
        let room = self.room(grows);
        let height = if physical(f64::from(wanted), self.scale) <= room {
            wanted
        } else {
            // Rounded down, so that it fits; at least the pill.
            #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
            let fits = (f64::from(room) / self.scale).floor().max(OVERLAY_HEIGHT) as u32;
            fits.min(wanted)
        };
        PillExtent { height, grows }
    }

    /// The window's rectangle at `extent`: the pill stays at [`Spot::base`].
    pub fn window(&self, extent: PillExtent) -> Rect {
        let height = physical(f64::from(extent.height), self.scale).max(self.base.height);
        let grown = i32::try_from(height - self.base.height).unwrap_or(i32::MAX);
        let y = match extent.grows {
            Grows::Up => self.base.y.saturating_sub(grown),
            Grows::Down => self.base.y,
        };
        Rect { y, height, ..self.base }
    }
}

/// Where the pill itself is in a window at `origin` of `size` that grew on `grows`: the origin of
/// its [`Spot::base`], whose size is `base`.
pub fn pill_in(origin: (i32, i32), size: (u32, u32), grows: Grows, base: (u32, u32)) -> (i32, i32) {
    let grown = i32::try_from(size.1.saturating_sub(base.1)).unwrap_or(i32::MAX);
    match grows {
        Grows::Up => (origin.0, origin.1.saturating_add(grown)),
        Grows::Down => origin,
    }
}

/// What the page asked for, what it was told, and where the window goes for it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Extent {
    /// The height the page asked for last, in logical pixels.
    wanted: u32,
    /// What the page was told last: the answer to its request, or an event.
    told: PillExtent,
    /// Where the window goes: its rectangle, and the scale of the monitor it is on.
    target: Option<(Rect, f64)>,
}

impl Default for Extent {
    fn default() -> Self {
        let wanted = wanted_height(OVERLAY_HEIGHT);
        Self { wanted, told: PillExtent { height: wanted, grows: Grows::Up }, target: None }
    }
}

impl Extent {
    /// The page asks for `height` logical pixels.
    pub fn ask(&mut self, height: f64) {
        self.wanted = wanted_height(height);
    }

    /// What the page knows.
    pub fn told(&self) -> PillExtent {
        self.told
    }

    /// Where the window goes.
    pub fn target(&self) -> Option<(Rect, f64)> {
        self.target
    }

    /// The pill goes to `spot`: the window's new target. `Some` when the page does not know the
    /// extent it has there.
    pub fn settle(&mut self, spot: &Spot) -> Option<PillExtent> {
        let extent = spot.extent(self.wanted);
        self.target = Some((spot.window(extent), spot.scale));
        (std::mem::replace(&mut self.told, extent) != extent).then_some(extent)
    }

    /// The page's request is answered: what it gets at `spot`, where the window goes next
    /// ([`Extent::settle`]), or as much as is known without one.
    pub fn expect(&mut self, spot: Option<&Spot>) -> PillExtent {
        self.told = spot.map_or(PillExtent { height: self.wanted, grows: self.told.grows }, |spot| spot.extent(self.wanted));
        self.told
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    use crate::overlay::pill_size_at;

    /// A Full HD monitor with a 40 px taskbar.
    const HD: Rect = Rect { x: 0, y: 0, width: 1920, height: 1040 };

    fn spot(y: i32, prefers: Grows) -> Spot {
        Spot { base: Rect { x: 720, y, width: 480, height: 64 }, area: Some(HD), scale: 1.0, prefers }
    }

    fn bottom_edge(rect: Rect) -> i64 {
        i64::from(rect.y) + i64::from(rect.height)
    }

    /// docs/dictation.md §39.10: at the bottom the window grows up over the pill, at the top it
    /// grows down, and the pill's own place never moves.
    #[test]
    fn the_window_grows_away_from_the_pill_and_the_pill_stays() {
        let bottom = spot(952, Grows::of(OverlayPlacement::Bottom));
        assert_eq!(bottom.window(bottom.extent(64)), bottom.base);
        for height in [65, 120, 300, 460] {
            let extent = bottom.extent(height);
            assert_eq!(extent, PillExtent { height, grows: Grows::Up });
            let window = bottom.window(extent);
            assert_eq!((window.x, window.width, window.height), (720, 480, height));
            assert_eq!(bottom_edge(window), bottom_edge(bottom.base), "the bottom edge stays at {height}");
            assert_eq!(pill_in((window.x, window.y), (window.width, window.height), extent.grows, pill_size_at(1.0)), (720, 952));
        }
        let top = spot(24, Grows::of(OverlayPlacement::Top));
        for height in [120, 460] {
            let extent = top.extent(height);
            assert_eq!(extent, PillExtent { height, grows: Grows::Down });
            let window = top.window(extent);
            assert_eq!((window.y, window.height), (24, height), "the top edge stays");
            assert_eq!(pill_in((window.x, window.y), (window.width, window.height), extent.grows, pill_size_at(1.0)), (720, 24));
        }
    }

    /// A pill the user dragged grows to the side its placement prefers, to the other one when the
    /// tallest panel does not fit there, and to the roomier one when it fits on neither; the side is
    /// the same for every height, and the window stays inside the work area.
    #[test]
    fn a_dragged_pill_grows_where_the_tallest_panel_fits() {
        // 460 px need the pill's bottom at 460 or lower to grow up, its top at 580 or higher down.
        for (y, prefers, grows) in [
            (396, Grows::Up, Grows::Up),
            (395, Grows::Up, Grows::Down),
            (0, Grows::Up, Grows::Down),
            (580, Grows::Down, Grows::Down),
            (581, Grows::Down, Grows::Up),
        ] {
            for height in [70, 200, 460] {
                let spot = spot(y, prefers);
                let extent = spot.extent(height);
                assert_eq!(extent, PillExtent { height, grows }, "the pill at {y}");
                let window = spot.window(extent);
                assert!(window.y >= HD.y && bottom_edge(window) <= bottom_edge(HD), "{window:?}");
            }
        }
        // A low screen: neither side has 460 px.
        let low = Rect { height: 600, ..HD };
        let at = |y, prefers| Spot { area: Some(low), ..spot(y, prefers) };
        assert_eq!(at(400, Grows::Down).extent(460), PillExtent { height: 460, grows: Grows::Up });
        assert_eq!(at(300, Grows::Down).extent(460), PillExtent { height: 364, grows: Grows::Up }, "364 px up, 300 px down");
        assert_eq!(at(200, Grows::Up).extent(460), PillExtent { height: 400, grows: Grows::Down }, "264 px up, 400 px down");
        assert_eq!(at(268, Grows::Up).grows(), Grows::Up, "332 px each: the preferred side");
        assert_eq!(at(268, Grows::Down).grows(), Grows::Down);
    }

    /// Another monitor: its own origin and scale, and a height that is cut to what its work area
    /// leaves.
    #[test]
    fn the_height_is_in_logical_pixels_of_the_pills_monitor() {
        let area = Rect { x: -2880, y: 100, width: 2880, height: 1560 };
        let (width, height) = pill_size_at(1.5);
        assert_eq!((width, height), (720, 96));
        let spot = Spot { base: Rect { x: -1800, y: 1528, width, height }, area: Some(area), scale: 1.5, prefers: Grows::Up };
        let extent = spot.extent(301);
        assert_eq!(extent, PillExtent { height: 301, grows: Grows::Up });
        // 301 × 1.5 = 451.5, rounded.
        assert_eq!(spot.window(extent), Rect { x: -1800, y: 1528 + 96 - 452, width: 720, height: 452 });
        let low = Spot { area: Some(Rect { height: 500, ..area }), base: Rect { y: 100 + 500 - 96 - 36, ..spot.base }, ..spot };
        let extent = low.extent(460);
        assert_eq!(extent, PillExtent { height: 309, grows: Grows::Up }, "464 px at 150 %");
        assert!(low.window(extent).y >= area.y);
    }

    /// Where the shell cannot tell what is around the window it grows from its top-left, like any
    /// window that is resized.
    #[test]
    fn a_window_whose_place_is_unknown_grows_down() {
        let spot = Spot { area: None, ..spot(0, Grows::Up) };
        assert_eq!(spot.extent(460), PillExtent { height: 460, grows: Grows::Down });
        assert_eq!(spot.window(spot.extent(460)), Rect { x: 720, y: 0, width: 480, height: 460 });
    }

    #[test]
    fn a_height_is_kept_inside_the_windows_limits() {
        for (asked, wanted) in [(0.0, 64), (64.0, 64), (64.2, 65), (300.0, 300), (460.0, 460), (9_000.0, 460), (-5.0, 64), (f64::NAN, 64), (f64::INFINITY, 64)]
        {
            assert_eq!(wanted_height(asked), wanted, "{asked}");
        }
    }

    /// The page hears of an extent it does not know, once; its own request is answered instead.
    #[test]
    fn the_page_is_told_what_it_does_not_know() {
        let mut extent = Extent::default();
        assert_eq!(extent.told(), PillExtent { height: 64, grows: Grows::Up });
        assert_eq!(extent.target(), None);
        assert_eq!(extent.settle(&spot(952, Grows::Up)), None, "the pill alone at the bottom");
        assert_eq!(extent.target(), Some((spot(952, Grows::Up).base, 1.0)));
        extent.ask(200.0);
        assert_eq!(extent.settle(&spot(952, Grows::Up)), Some(PillExtent { height: 200, grows: Grows::Up }));
        assert_eq!(extent.settle(&spot(952, Grows::Up)), None, "the same again");
        // Dragged to the top: the pill's other side.
        assert_eq!(extent.settle(&spot(0, Grows::Up)), Some(PillExtent { height: 200, grows: Grows::Down }));
        assert_eq!(extent.target(), Some((Rect { x: 720, y: 0, width: 480, height: 200 }, 1.0)));
        // The page's own request: the answer comes first, and the window that follows it is no news.
        extent.ask(300.0);
        assert_eq!(extent.expect(Some(&spot(952, Grows::Up))), PillExtent { height: 300, grows: Grows::Up });
        assert_eq!(extent.target(), Some((Rect { x: 720, y: 0, width: 480, height: 200 }, 1.0)));
        assert_eq!(extent.settle(&spot(952, Grows::Up)), None, "the page knows");
        assert_eq!(extent.target(), Some((Rect { x: 720, y: 716, width: 480, height: 300 }, 1.0)));
        extent.ask(80.0);
        assert_eq!(extent.expect(None), PillExtent { height: 80, grows: Grows::Up });
        assert_eq!(serde_json::to_string(&extent.told()).unwrap(), r#"{"height":80,"grows":"up"}"#);
    }
}
