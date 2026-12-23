//! The icons of the applications the history names (docs/dictation.md §18.12): this system's
//! lookup, for the core to ask. When to ask, what to keep and what to answer the interface is the
//! core's (`voltip_core::app_icons`).

use std::path::Path;
use std::sync::Arc;

use voltip_core::app_icons::{AppIcon, AppIconSource, AppIcons};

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
    fn icon(&self, _app_id: &str, _window: Option<u64>) -> Result<Option<AppIcon>, String> {
        Ok(None)
    }
}
