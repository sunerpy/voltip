//! The icons of the applications the history names (docs/dictation.md §18.12): this system's
//! lookup (`voltip_apps`), for the core to ask. When to ask, what to keep and what to answer the
//! interface is the core's (`voltip_core::app_icons`).

use std::path::Path;
use std::sync::Arc;

use voltip_core::app_icons::{AppIcon, AppIconSource, AppIcons, IconFormat, MAX_PNG_BYTES, MAX_PNG_SIDE, MAX_SVG_BYTES};

// The core refuses what is over its bounds: whatever the lookup finds has to be within them.
const _: () = assert!(voltip_apps::MAX_PNG_BYTES <= MAX_PNG_BYTES && voltip_apps::MAX_SVG_BYTES <= MAX_SVG_BYTES);
const _: () = assert!(voltip_apps::ICON_SIZE <= MAX_PNG_SIDE);

/// The icons kept under `data_dir`, asked of this system.
pub fn kept_in(data_dir: &Path) -> Arc<AppIcons> {
    AppIcons::new(data_dir, Arc::new(SystemIcons))
}

/// The applications of this system. The one place the platform's lookup is called from: on a
/// thread of the core's that nothing waits for.
#[derive(Debug)]
pub struct SystemIcons;

impl AppIconSource for SystemIcons {
    /// `Ok(None)`: the interface draws the application's letter.
    fn icon(&self, app_id: &str, window: Option<u64>) -> Result<Option<AppIcon>, String> {
        let icon = voltip_apps::icon(app_id, window)?;
        Ok(icon.map(|icon| AppIcon {
            format: match icon.format {
                voltip_apps::IconFormat::Png => IconFormat::Png,
                voltip_apps::IconFormat::Svg => IconFormat::Svg,
            },
            bytes: icon.bytes,
        }))
    }
}
