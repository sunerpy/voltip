//! Which part of the pill's window takes clicks (docs/dictation.md §39.10), apart from the window so
//! that the tests drive it. The window is wider and taller than the pill: around the capsule, around
//! the box and between the two there is nothing to see, and a click there belongs to the application
//! behind it. The page says where the pill is ([`ClickArea`]); `overlay.rs` hands that to the X
//! server or the Wayland compositor as the window's input region, and on Windows and macOS, which
//! let a window take clicks either whole or not at all, follows the pointer while the pill shows.

use std::time::Duration;

use serde::Deserialize;

/// A part of the pill's page that takes clicks, in device pixels from the page's top-left.
#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
pub struct ClickArea {
    /// Left edge.
    pub x: f64,
    /// Top edge.
    pub y: f64,
    /// Width.
    pub width: f64,
    /// Height.
    pub height: f64,
}

impl ClickArea {
    fn holds(&self, (x, y): (f64, f64)) -> bool {
        (self.x..self.x + self.width).contains(&x) && (self.y..self.y + self.height).contains(&y)
    }

    /// The area in units of `factor` device pixels (GTK's), grown to whole units: left, top, width,
    /// height.
    pub fn in_units(&self, factor: i32) -> (i32, i32, i32, i32) {
        let factor = f64::from(factor.max(1));
        // Inside a window of at most 480 × 460 logical pixels: far inside i32.
        #[allow(clippy::cast_possible_truncation)]
        let whole = |v: f64| v as i32;
        let (left, top) = (whole((self.x / factor).floor()), whole((self.y / factor).floor()));
        let (right, bottom) = (whole(((self.x + self.width) / factor).ceil()), whole(((self.y + self.height) / factor).ceil()));
        (left, top, right - left, bottom - top)
    }
}

/// Whether a click at `pointer` (device pixels from the window's top-left) is the pill's. A page
/// that has not said where the pill is (`None`) has the whole window.
pub fn takes_click(areas: Option<&[ClickArea]>, pointer: (f64, f64)) -> bool {
    areas.is_none_or(|areas| areas.iter().any(|area| area.holds(pointer)))
}

/// How soon the pointer is looked at again when it is in the window: before a click can follow it
/// onto a button.
const NEAR: Duration = Duration::from_millis(30);
/// How soon when it is anywhere else.
const FAR: Duration = Duration::from_millis(100);

/// How long the pointer is left alone after it was at `pointer`, over a window of `size`.
pub fn look_again_in(pointer: (f64, f64), size: (f64, f64)) -> Duration {
    let window = ClickArea { x: 0.0, y: 0.0, width: size.0, height: size.1 };
    if window.holds(pointer) { NEAR } else { FAR }
}

/// The pointer's place in the window, in the window's device pixels. `cursor` and `origin` are what
/// tao answers for the pointer and the page's top-left: both physical on Windows; on macOS points
/// multiplied by a monitor's scale, the primary one's for the pointer (`cursor_scale`), the window's
/// own for the page (`scale`), which is what `points` says.
pub fn pointer_in(cursor: (f64, f64), origin: (f64, f64), points: bool, cursor_scale: f64, scale: f64) -> (f64, f64) {
    let to = if points { scale / cursor_scale } else { 1.0 };
    (cursor.0 * to - origin.0, cursor.1 * to - origin.1)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A box over a capsule, as the page lays them out at 100 %.
    const BOX: ClickArea = ClickArea { x: 20.0, y: 100.0, width: 440.0, height: 116.0 };
    const CAPSULE: ClickArea = ClickArea { x: 136.0, y: 226.0, width: 208.0, height: 44.0 };

    #[test]
    fn a_click_is_the_pills_only_where_the_pill_is() {
        let areas = [BOX, CAPSULE];
        for (at, pill) in [
            ((240.0, 150.0), true),
            ((240.0, 248.0), true),
            ((20.0, 100.0), true),
            // The gap between the two, the space beside the capsule, over the box and under it all.
            ((240.0, 221.0), false),
            ((80.0, 248.0), false),
            ((460.0, 150.0), false),
            ((240.0, 40.0), false),
            ((240.0, 270.0), false),
        ] {
            assert_eq!(takes_click(Some(&areas), at), pill, "{at:?}");
        }
        assert!(!takes_click(Some(&[]), (240.0, 150.0)), "a page with nothing on it");
        assert!(takes_click(None, (1.0, 1.0)), "a page that has not said where the pill is");
    }

    #[test]
    fn the_pointer_is_looked_at_more_often_inside_the_window() {
        let size = (480.0, 280.0);
        assert_eq!(look_again_in((1.0, 1.0), size), NEAR);
        for outside in [(-1.0, 10.0), (480.0, 10.0), (10.0, 280.0)] {
            assert_eq!(look_again_in(outside, size), FAR, "{outside:?}");
        }
        assert!(NEAR < FAR);
    }

    /// GTK counts in whole units of its scale: an area never loses the edge of the pill to it.
    #[test]
    fn an_area_grows_to_whole_units() {
        assert_eq!(CAPSULE.in_units(1), (136, 226, 208, 44));
        let doubled = ClickArea { x: 41.0, y: 200.0, width: 881.0, height: 213.0 };
        assert_eq!(doubled.in_units(2), (20, 100, 441, 107));
        assert_eq!(BOX.in_units(0), (20, 100, 440, 116), "no scale is 1");
    }

    #[test]
    fn the_pointers_place_is_in_the_windows_own_pixels() {
        // Windows: physical pixels all over, whatever the monitors' scales.
        assert_eq!(pointer_in((1700.0, 900.0), (1500.0, 800.0), false, 1.0, 1.5), (200.0, 100.0));
        // macOS, both on the primary Retina display: (850, 450) points over a window at (750, 400).
        assert_eq!(pointer_in((1700.0, 900.0), (1500.0, 800.0), true, 2.0, 2.0), (200.0, 100.0));
        // The window on a display at 1×, the primary one at 2×.
        assert_eq!(pointer_in((1700.0, 900.0), (750.0, 400.0), true, 2.0, 1.0), (100.0, 50.0));
    }

    /// The page's list as it comes over the bridge.
    #[test]
    fn an_area_is_read_from_the_page() {
        let areas: Result<Vec<ClickArea>, _> = serde_json::from_str(r#"[{"x":136,"y":226,"width":208,"height":44}]"#);
        assert_eq!(areas.ok(), Some(vec![CAPSULE]));
    }
}
