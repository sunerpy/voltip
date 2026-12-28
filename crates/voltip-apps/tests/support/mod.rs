//! What the tests against real applications share.

use std::path::Path;

use voltip_apps::pixels::Pixels;
use voltip_apps::{AppIcon, IconFormat};

/// Writes the icon to the directory `VOLTIP_APPS_OUT` names, for looking at it.
fn save(id: &str, icon: &AppIcon) {
    let Some(folder) = std::env::var_os("VOLTIP_APPS_OUT") else { return };
    std::fs::create_dir_all(&folder).unwrap();
    let ending = if icon.format == IconFormat::Png { "png" } else { "svg" };
    std::fs::write(Path::new(&folder).join(format!("{id}.{ending}")), &icon.bytes).unwrap();
}

/// The picture of an icon that can be shown: a PNG, square, at most 64 pixels on a side, and
/// neither empty nor one block of one colour.
pub fn check(id: &str, icon: &AppIcon) -> Pixels {
    save(id, icon);
    assert_eq!(icon.format, IconFormat::Png, "{id}");
    let pixels = Pixels::decode_png(&icon.bytes).unwrap_or_else(|| panic!("{id}: not a PNG"));
    assert_eq!(pixels.width(), pixels.height(), "{id}: not square");
    assert!((16..=64).contains(&pixels.width()), "{id}: {pixels:?}");
    let all = pixels.rgba().as_chunks::<4>().0;
    assert!(all.iter().filter(|p| p[3] > 0).count() * 10 > all.len(), "{id}: next to nothing of it shows");
    let first = all.iter().find(|p| p[3] == 255).unwrap_or_else(|| panic!("{id}: nothing of it is opaque"));
    assert!(all.iter().any(|p| p[3] == 255 && p != first), "{id}: one block of one colour");
    pixels
}

/// The same for an application whose icon may be a drawing.
#[cfg(target_os = "linux")]
pub fn check_any(id: &str, icon: &AppIcon) -> String {
    if icon.format == IconFormat::Png {
        return format!("{:?}", check(id, icon));
    }
    save(id, icon);
    assert!(std::str::from_utf8(&icon.bytes).is_ok_and(|text| text.contains("<svg")), "{id}: not a drawing");
    format!("{icon:?}")
}
