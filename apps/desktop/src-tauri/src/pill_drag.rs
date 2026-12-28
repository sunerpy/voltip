//! The pill's drag and the place it keeps (docs/dictation.md §38), apart from the window so that
//! the tests drive them: the geometry in physical pixels, the drag session, and the dropped place
//! that wins until the core's settings carry it. `overlay.rs` wires them to the pill window.

use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use voltip_core::{OVERLAY_POSITION_MAX, OverlayPosition};

/// A drag that hears nothing for this long ends by itself, at the place the pill was last moved to:
/// its `end` was lost (the pill's page reloaded, the webview stopped), or the user holds the pill
/// still. A pending hide then happens.
pub const DRAG_IDLE_LIMIT: Duration = Duration::from_secs(10);
/// No drag lasts longer than this.
pub const DRAG_LIMIT: Duration = Duration::from_secs(60);
/// How long the place a drag ended at wins over the settings before the core's `Settings` carry it
/// ([`Dropped`]): longer than the core takes, short enough that a save that failed does not keep
/// the pill there.
pub const DROPPED_WINS_FOR: Duration = Duration::from_secs(5);

/// A rectangle in physical pixels: origin and size.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Rect {
    /// Left edge.
    pub x: i32,
    /// Top edge.
    pub y: i32,
    /// Width.
    pub width: u32,
    /// Height.
    pub height: u32,
}

impl Rect {
    fn contains(&self, (x, y): (i32, i32)) -> bool {
        let (right, bottom) = (i64::from(self.x) + i64::from(self.width), i64::from(self.y) + i64::from(self.height));
        i64::from(x) >= i64::from(self.x) && i64::from(x) < right && i64::from(y) >= i64::from(self.y) && i64::from(y) < bottom
    }
}

/// A monitor as the drag sees it: its name and its work area (the screen without the taskbar or
/// the dock), in physical pixels.
#[derive(Clone, Debug, PartialEq)]
pub struct Screen {
    /// The name the system gives it, if any.
    pub name: Option<String>,
    /// The whole monitor.
    pub bounds: Rect,
    /// Its work area.
    pub work_area: Rect,
    /// Its scale: physical pixels per logical pixel (1.5 at 150 %).
    pub scale: f64,
}

/// The room `area` leaves around a window of `size` along one axis: 0 when the window is larger.
fn room(area: u32, size: u32) -> i64 {
    i64::from(area.saturating_sub(size))
}

fn to_i32(value: i64) -> i32 {
    i32::try_from(value.clamp(i64::from(i32::MIN), i64::from(i32::MAX))).unwrap_or_default()
}

/// Where a window of `size` goes on `area` for `position`'s shares of the room around it.
pub fn origin_for(position: &OverlayPosition, size: (u32, u32), area: Rect) -> (i32, i32) {
    let along = |start: i32, area: u32, size: u32, share: u16| {
        let share = i64::from(share.min(OVERLAY_POSITION_MAX));
        to_i32(i64::from(start) + (room(area, size) * share + i64::from(OVERLAY_POSITION_MAX) / 2) / i64::from(OVERLAY_POSITION_MAX))
    };
    (along(area.x, area.width, size.0, position.x), along(area.y, area.height, size.1, position.y))
}

/// `origin` moved as little as possible so that the whole window of `size` is inside `area`; on an
/// area smaller than the window, its top-left corner is the area's.
pub fn clamp_origin(origin: (i32, i32), size: (u32, u32), area: Rect) -> (i32, i32) {
    let along = |at: i32, start: i32, area: u32, size: u32| to_i32(i64::from(at).clamp(i64::from(start), i64::from(start) + room(area, size)));
    (along(origin.0, area.x, area.width, size.0), along(origin.1, area.y, area.height, size.1))
}

/// The shares of a window of `size` at `origin` (inside `area`) on the monitor named `monitor`.
pub fn position_of(origin: (i32, i32), size: (u32, u32), area: Rect, monitor: Option<String>) -> OverlayPosition {
    let share = |at: i32, start: i32, area: u32, size: u32| {
        let room = room(area, size);
        if room == 0 {
            return 0;
        }
        let offset = (i64::from(at) - i64::from(start)).clamp(0, room);
        u16::try_from((offset * i64::from(OVERLAY_POSITION_MAX) + room / 2) / room).unwrap_or(OVERLAY_POSITION_MAX)
    };
    OverlayPosition { monitor, x: share(origin.0, area.x, area.width, size.0), y: share(origin.1, area.y, area.height, size.1) }
}

/// The monitor a window of `size` at `origin` is on: the one that holds its centre (its taskbar
/// included), else the primary one, else the first.
pub fn screen_under<'a>(origin: (i32, i32), size: (u32, u32), screens: &'a [Screen], primary: Option<&'a Screen>) -> Option<&'a Screen> {
    let centre = (to_i32(i64::from(origin.0) + i64::from(size.0) / 2), to_i32(i64::from(origin.1) + i64::from(size.1) / 2));
    screens.iter().find(|screen| screen.bounds.contains(centre)).or(primary).or_else(|| screens.first())
}

/// The monitor a saved position names, else the primary one (the position keeps its name, so the
/// pill goes back to that monitor once it is connected again), else the first.
pub fn screen_named<'a>(name: Option<&str>, screens: &'a [Screen], primary: Option<&'a Screen>) -> Option<&'a Screen> {
    name.and_then(|name| screens.iter().find(|screen| screen.name.as_deref() == Some(name))).or(primary).or_else(|| screens.first())
}

/// The point of the pill's page that was pressed, from the page's top-left (`page`, on the screen),
/// in physical pixels: the one the page said (`pressed`, device pixels), else the one under the
/// cursor now. The cursor is what the shell reads when it handles the start, which can be any
/// time after the press (the X11 smoke on CI, 2026-12-03), so it is only the fallback.
pub fn pressed_on_page(pressed: Option<(f64, f64)>, page: (i32, i32), cursor: (f64, f64)) -> (f64, f64) {
    pressed.unwrap_or((cursor.0 - f64::from(page.0), cursor.1 - f64::from(page.1)))
}

/// One drag of the pill, from its `start` to its `end` (docs/dictation.md §38).
#[derive(Clone, Debug, PartialEq)]
pub struct Drag {
    /// The webview's name for this drag.
    pub id: u64,
    /// The point of the window that is held, as shares of the window's size: it stays under the
    /// cursor when the window changes size on a monitor of another scale.
    grab: (f64, f64),
    /// The last message taken.
    seq: u64,
    started: Instant,
    heard: Instant,
    /// Where the window was put last.
    pub origin: (i32, i32),
}

impl Drag {
    /// A drag of a window of `size` at `origin` whose page was pressed at `pressed`, measured from
    /// the top-left of the page (`page`, on the screen), all in physical pixels. The point held is
    /// the one pressed: the cursor is not read here, so it does not matter how far the pointer had
    /// moved by the time the shell heard of the drag.
    pub fn start(id: u64, seq: u64, pressed: (f64, f64), page: (i32, i32), origin: (i32, i32), size: (u32, u32), now: Instant) -> Self {
        let share = |press: f64, origin: i32, size: u32| if size == 0 { 0.0 } else { ((press - f64::from(origin)) / f64::from(size)).clamp(0.0, 1.0) };
        let press = (f64::from(page.0) + pressed.0, f64::from(page.1) + pressed.1);
        Self { id, grab: (share(press.0, origin.0, size.0), share(press.1, origin.1, size.1)), seq, started: now, heard: now, origin }
    }

    /// Where the window goes with the cursor at `cursor` and the window of `size`: the held point
    /// under the cursor. `None` for a message of this drag that is not newer than the last one taken
    /// (they can arrive out of order only if something reorders them; the newest wins).
    pub fn follow(&mut self, seq: u64, cursor: (f64, f64), size: (u32, u32), now: Instant) -> Option<(i32, i32)> {
        if seq <= self.seq {
            return None;
        }
        self.seq = seq;
        self.heard = now;
        let along = |cursor: f64, share: f64, size: u32| {
            let at = (cursor - share * f64::from(size)).round();
            // Screen coordinates are far inside i32; the clamp only keeps the conversion defined.
            #[allow(clippy::cast_possible_truncation)]
            let at = at.clamp(f64::from(i32::MIN), f64::from(i32::MAX)) as i32;
            at
        };
        self.origin = (along(cursor.0, self.grab.0, size.0), along(cursor.1, self.grab.1, size.1));
        Some(self.origin)
    }

    /// Whether the drag has ended by itself: nothing heard for [`DRAG_IDLE_LIMIT`], or longer than
    /// [`DRAG_LIMIT`] in all.
    pub fn expired(&self, now: Instant) -> bool {
        now.duration_since(self.heard) >= DRAG_IDLE_LIMIT || now.duration_since(self.started) >= DRAG_LIMIT
    }

    /// When [`Drag::expired`] turns true if nothing is heard before.
    pub fn deadline(&self) -> Instant {
        (self.heard + DRAG_IDLE_LIMIT).min(self.started + DRAG_LIMIT)
    }
}

/// The place a drag ended at, until the core's settings carry it ([`DROPPED_WINS_FOR`]): the next
/// phase of a take may come before the core has saved it, and must not put the pill back.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Dropped {
    position: OverlayPosition,
    at: Instant,
}

impl Dropped {
    /// The place a drag ended at, at `at`.
    pub fn new(position: OverlayPosition, at: Instant) -> Self {
        Self { position, at }
    }

    /// The place to use with `saved` in the settings at `now`, and whether this one is done with:
    /// the settings carry it, or it has had its time.
    pub fn resolve(&self, saved: Option<&OverlayPosition>, now: Instant) -> (Option<OverlayPosition>, bool) {
        if saved == Some(&self.position) || now.duration_since(self.at) >= DROPPED_WINS_FOR {
            (saved.cloned(), true)
        } else {
            (Some(self.position.clone()), false)
        }
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    const HD: Rect = Rect { x: 0, y: 0, width: 1920, height: 1040 };
    const UHD: Rect = Rect { x: 0, y: 0, width: 3840, height: 2080 };
    const PILL: (u32, u32) = (480, 64);

    fn at(monitor: Option<&str>, x: u16, y: u16) -> OverlayPosition {
        OverlayPosition { monitor: monitor.map(str::to_owned), x, y }
    }

    /// docs/dictation.md §38: the shares and the origin they give are the same place, to the pixel.
    #[test]
    fn shares_and_origins_are_the_same_place() {
        for origin in [(0, 0), (1440, 976), (720, 488), (1, 975), (1439, 1)] {
            let position = position_of(origin, PILL, HD, None);
            assert_eq!(origin_for(&position, PILL, HD), origin, "{origin:?} → {position:?}");
        }
        assert_eq!(position_of((0, 0), PILL, HD, None), at(None, 0, 0));
        assert_eq!(position_of((1440, 976), PILL, HD, None), at(None, OVERLAY_POSITION_MAX, OVERLAY_POSITION_MAX));
        let area = Rect { x: -1920, y: 200, ..HD };
        assert_eq!(origin_for(&at(Some("left"), OVERLAY_POSITION_MAX, 0), PILL, area), (-480, 200), "a monitor left of the primary one");
    }

    /// The same shares on a monitor of another size or scale: the same place relative to the screen.
    #[test]
    fn the_same_shares_land_at_the_same_place_on_a_larger_screen() {
        let position = position_of((360, 244), PILL, HD, None);
        // A 4K screen at 200 %: the window is twice as large in physical pixels.
        assert_eq!(origin_for(&position, (960, 128), UHD), (720, 488));
        assert_eq!(origin_for(&at(None, 5_000, 5_000), PILL, HD), (720, 488));
    }

    /// A drop partly off the screen is put back inside, the whole window, so that a state that is
    /// wider later still fits; a work area smaller than the window takes its top-left corner.
    #[test]
    fn a_drop_partly_off_the_screen_is_put_back_inside() {
        assert_eq!(clamp_origin((-100, 1000), PILL, HD), (0, 976));
        assert_eq!(clamp_origin((1700, -40), PILL, HD), (1440, 0));
        assert_eq!(clamp_origin((300, 400), PILL, HD), (300, 400), "a window inside stays");
        let tiny = Rect { x: 10, y: 20, width: 300, height: 50 };
        assert_eq!(clamp_origin((500, 500), PILL, tiny), (10, 20));
        assert_eq!(position_of((10, 20), PILL, tiny, None), at(None, 0, 0));
        assert_eq!(origin_for(&at(None, OVERLAY_POSITION_MAX, OVERLAY_POSITION_MAX), PILL, tiny), (10, 20));
    }

    /// The window's centre names its monitor; a centre between monitors takes the primary one. A
    /// saved monitor that is not connected puts the pill on the primary one.
    #[test]
    fn the_monitor_is_the_one_under_the_centre_or_the_one_saved_else_the_primary() {
        let primary = Screen { name: Some(r"\\.\DISPLAY1".into()), bounds: Rect { x: 0, y: 0, width: 1920, height: 1080 }, work_area: HD, scale: 1.0 };
        let right = Screen {
            name: Some(r"\\.\DISPLAY2".into()),
            bounds: Rect { x: 1920, y: 0, width: 3840, height: 2160 },
            work_area: Rect { x: 1920, y: 0, ..UHD },
            scale: 2.0,
        };
        let screens = [primary.clone(), right.clone()];
        assert_eq!(screen_under((1800, 500), PILL, &screens, Some(&primary)), Some(&right), "the centre is past 1920");
        assert_eq!(screen_under((1000, 500), PILL, &screens, Some(&primary)), Some(&primary));
        assert_eq!(screen_under((-5000, -5000), PILL, &screens, Some(&primary)), Some(&primary), "between monitors");
        assert_eq!(screen_under((0, 0), PILL, &screens, None), Some(&primary), "no primary reported: the first");
        assert_eq!(screen_named(Some(r"\\.\DISPLAY2"), &screens, Some(&primary)), Some(&right));
        assert_eq!(screen_named(Some(r"\\.\DISPLAY9"), &screens, Some(&primary)), Some(&primary), "not connected");
        assert_eq!(screen_named(None, &screens, Some(&primary)), Some(&primary));
        assert_eq!(screen_named(Some("x"), &[], None), None);
    }

    /// Review of 2026-12-01: a pill let go with its centre over the other monitor's taskbar is on that
    /// monitor (inside its bounds, outside its work area): it goes inside that monitor's work area,
    /// not over to the primary one.
    #[test]
    fn regression_a_drop_over_the_other_monitors_taskbar_stays_on_that_monitor() {
        let primary = Screen { name: Some("primary".into()), bounds: Rect { x: 0, y: 0, width: 1920, height: 1080 }, work_area: HD, scale: 1.0 };
        let right = Screen {
            name: Some("right".into()),
            bounds: Rect { x: 1920, y: 0, width: 1920, height: 1080 },
            work_area: Rect { x: 1920, y: 0, width: 1920, height: 1040 },
            scale: 1.0,
        };
        let screens = [primary.clone(), right.clone()];
        // Its centre at 2400,1060: on the right monitor's taskbar.
        let origin = (2160, 1028);
        let under = screen_under(origin, PILL, &screens, Some(&primary));
        assert_eq!(under, Some(&right), "the pill would jump to the primary monitor");
        assert_eq!(clamp_origin(origin, PILL, right.work_area), (2160, 976));
    }

    /// The held point stays under the cursor, and on a monitor of another scale too, where Windows
    /// gives the window another size (480×64 at 100 % is 720×96 at 150 %).
    #[test]
    fn the_point_held_stays_under_the_cursor_on_a_monitor_of_another_scale() {
        let now = Instant::now();
        let mut drag = Drag::start(1, 0, (240.0, 32.0), (1000, 968), (1000, 968), PILL, now);
        assert_eq!(drag.follow(1, (1300.0, 900.0), PILL, now), Some((1060, 868)));
        // Across to a 150 % monitor: the cursor is still at the window's middle.
        let origin = drag.follow(2, (2500.0, 700.0), (720, 96), now).unwrap();
        assert_eq!(origin, (2500 - 360, 700 - 48));
        assert_eq!(drag.origin, origin);
    }

    /// The X11 smoke of 2026-12-01: a drag of (−200, −150) left the pill at 260,590 from 400,712.
    /// The drag begins only once the pointer has moved 4 px, and xdotool's first move was 25 px:
    /// the point held was taken where the drag began, so the pill trailed the cursor by that much.
    /// The point held is where the pointer was pressed: 240,28 into the page of a window at 400,712.
    #[test]
    fn regression_the_point_held_is_where_the_pointer_was_pressed_not_where_the_drag_began() {
        let now = Instant::now();
        let mut drag = Drag::start(1, 0, (240.0, 28.0), (400, 712), (400, 712), PILL, now);
        assert_eq!(drag.follow(1, (440.0, 590.0), PILL, now), Some((200, 562)), "the pill trails the cursor");
    }

    /// Where the page does not start at the window's top-left (a frame around it), the point held
    /// is still the one pressed on the page.
    #[test]
    fn the_point_held_is_measured_from_the_page() {
        let now = Instant::now();
        let mut drag = Drag::start(1, 0, (240.0, 28.0), (401, 713), (400, 712), PILL, now);
        assert_eq!(drag.follow(1, (440.0, 590.0), PILL, now), Some((199, 561)));
    }

    /// The X11 smoke on CI, 2026-12-03 (PR run 46955255353): a drag of (−200, −150) left the pill
    /// at 220,577 from 400,712, one xdotool step (20, 15) short. The shell read the cursor when it
    /// handled the start (`phase=Start … cursor=(560.0, 680.0)`), one step further than where the
    /// page had measured the move (−60, −45), so the point held was off by that step (the old
    /// start, cursor minus the page's move, gave 220,577 for these numbers in this test before the
    /// fix). The start carries the point pressed on the page instead, and the cursor the shell
    /// reads then is only the fallback; the messages of that run, from the start the shell heard
    /// late to the end, keep the pill's held point under the cursor.
    #[test]
    fn regression_the_point_held_does_not_depend_on_when_the_start_is_handled() {
        let now = Instant::now();
        // Pressed at 640,740, 240,28 into the page of the window at 400,712; the shell handled the
        // start with the cursor at 560,680.
        let pressed = pressed_on_page(Some((240.0, 28.0)), (400, 712), (560.0, 680.0));
        assert_eq!(pressed, (240.0, 28.0), "the cursor read late is not the point pressed");
        let mut drag = Drag::start(1, 0, pressed, (400, 712), (400, 712), PILL, now);
        let cursors = [(560.0, 680.0), (540.0, 665.0), (520.0, 650.0), (500.0, 635.0), (480.0, 620.0), (460.0, 605.0), (440.0, 590.0)];
        for (seq, cursor) in (1..).zip(cursors) {
            #[allow(clippy::cast_possible_truncation)]
            let expected = ((cursor.0 - 240.0) as i32, (cursor.1 - 28.0) as i32);
            assert_eq!(drag.follow(seq, cursor, PILL, now), Some(expected), "the pill trails the cursor at {cursor:?}");
        }
        assert_eq!(drag.origin, (200, 562));
        // A start without the point: the one under the cursor when the shell handles it.
        assert_eq!(pressed_on_page(None, (400, 712), (560.0, 680.0)), (160.0, -32.0));
    }

    /// Messages that are not newer are dropped; a drag ends by itself after a silence or in all.
    #[test]
    fn an_old_message_is_dropped_and_a_drag_ends_by_itself() {
        let now = Instant::now();
        let mut drag = Drag::start(7, 0, (10.0, 10.0), (0, 0), (0, 0), PILL, now);
        assert_eq!(drag.follow(2, (20.0, 10.0), PILL, now), Some((10, 0)));
        assert_eq!(drag.follow(1, (99.0, 99.0), PILL, now), None, "an older move");
        assert_eq!(drag.follow(2, (99.0, 99.0), PILL, now), None, "the same move again");
        assert_eq!(drag.origin, (10, 0));
        assert!(!drag.expired(now + DRAG_IDLE_LIMIT - Duration::from_millis(1)));
        assert!(drag.expired(now + DRAG_IDLE_LIMIT));
        assert_eq!(drag.deadline(), now + DRAG_IDLE_LIMIT);
        let mut long = Drag::start(8, 0, (0.0, 0.0), (0, 0), (0, 0), PILL, now);
        for seq in 1..=12 {
            long.follow(seq, (1.0, 1.0), PILL, now + Duration::from_secs(seq * 5));
        }
        assert!(long.expired(now + DRAG_LIMIT), "moving all along, a drag still ends at the limit");
    }

    /// docs/dictation.md §38: until the core's settings carry the dropped place, it wins over them;
    /// once they do, or after a while (a save that failed), the settings decide again.
    #[test]
    fn the_dropped_place_wins_until_the_settings_carry_it() {
        let now = Instant::now();
        let dropped = Dropped::new(at(None, 1, 2), now);
        assert_eq!(dropped.resolve(None, now), (Some(at(None, 1, 2)), false), "the core has not saved it yet");
        assert_eq!(dropped.resolve(Some(&at(None, 9, 9)), now), (Some(at(None, 1, 2)), false), "an older place");
        assert_eq!(dropped.resolve(Some(&at(None, 1, 2)), now), (Some(at(None, 1, 2)), true), "saved");
        assert_eq!(dropped.resolve(None, now + DROPPED_WINS_FOR), (None, true), "its time is up");
    }
}
