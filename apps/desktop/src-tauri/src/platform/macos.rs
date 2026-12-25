//! macOS facts: TCC answers through `tauri-plugin-macos-permissions` (docs/dictation.md §15.1) and
//! the frontmost application through AppKit (§18.2). The plugin's functions are plain
//! `pub async fn`s; calling them from Rust keeps its twelve webview commands unregistered (no
//! capability grant needed).

use std::ptr::NonNull;
use std::sync::Arc;

use objc2::runtime::{AnyObject, NSObjectProtocol as _};
use objc2::{class, msg_send};
use objc2_app_kit::{NSRunningApplication, NSWorkspace, NSWorkspaceDidWakeNotification, NSWorkspaceSessionDidBecomeActiveNotification};
use objc2_foundation::{NSLocale, NSNotification, NSString};
use tauri_plugin_macos_permissions as tcc;
use voltip_core::ForegroundApp;
use voltip_platform::foreground::from_bundle;
use voltip_platform::{Permission, PermissionReport, PermissionState, av_refused};

/// The first of the user's preferred languages (`NSLocale.preferredLanguages`, e.g. `zh-Hans-CN`):
/// what WKWebView reports as `navigator.language`, so what `settings.locale = "system"` resolves
/// with.
pub fn preferred_language() -> Option<String> {
    NSLocale::preferredLanguages().firstObject().map(|language| language.to_string())
}

/// The frontmost application when a take starts (docs/dictation.md §18.2): its bundle identifier
/// (the id) and localised name. Voltip itself, or an application without a bundle id, is no
/// answer, and the log says which. No window title: reading it needs the Accessibility API, not used
/// here. `NSWorkspace` is not main-thread-only, so the core's blocking thread may ask.
pub fn foreground_app() -> Result<Option<ForegroundApp>, String> {
    // Neither a title nor a name goes into the log.
    let unnamed = |why: &str| tracing::debug!(why, "the window in front names no application");
    let Some(front) = NSWorkspace::sharedWorkspace().frontmostApplication() else {
        unnamed("no application in front");
        return Ok(None);
    };
    let current = NSRunningApplication::currentApplication();
    let current: &AnyObject = &current;
    if front.isEqual(Some(current)) {
        unnamed("own window");
        return Ok(None);
    }
    let bundle = front.bundleIdentifier().map(|s| s.to_string());
    let name = front.localizedName().map(|s| s.to_string());
    // macOS names no window here; the front process stands in for it.
    let window = u64::try_from(front.processIdentifier()).ok();
    let Some(id) = from_bundle(bundle.as_deref(), name.as_deref()) else {
        unnamed("an application without a bundle id");
        return Ok(None);
    };
    Ok(Some(ForegroundApp { app_id: id.app_id, name: id.name, title: None, window }))
}

/// Both TCC states. The APIs are boolean (`AXIsProcessTrusted`,
/// `AVCaptureDevice.authorizationStatus == authorized`), so `false` reads as `denied`: the
/// onboarding step then offers the request rather than assuming a prompt will come.
pub async fn permissions_status() -> PermissionReport {
    let microphone = tcc::check_microphone_permission().await;
    let accessibility = tcc::check_accessibility_permission().await;
    PermissionReport::for_host()
        .with(Permission::Microphone, PermissionState::from_flag(microphone))
        .with(Permission::Accessibility, PermissionState::from_flag(accessibility))
}

/// System Settings ▸ Privacy & Security ▸ Microphone.
const MICROPHONE_SETTINGS_URI: &str = "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone";

/// `AVCaptureDevice.authorizationStatus(for: .audio)`, the number behind the plugin's boolean.
#[allow(unsafe_code)]
fn microphone_status() -> isize {
    // The value of `AVMediaTypeAudio`.
    let audio = NSString::from_str("soun");
    // SAFETY: a class method of AVFoundation, which the plugin links, with the signature Apple
    // documents: an `NSString` in, an `NSInteger` out. It only reads.
    unsafe { msg_send![class!(AVCaptureDevice), authorizationStatusForMediaType: &*audio] }
}

/// Trigger the system's own flow: the microphone consent sheet (`requestAccessForMediaType:`), or
/// its page in System Settings once that was refused, because the sheet comes only once; or the
/// Accessibility prompt (`AXIsProcessTrustedWithOptions` with the prompt option, which opens
/// System Settings ▸ Privacy ▸ Accessibility).
pub async fn permissions_request(permission: Permission) -> Result<(), String> {
    match permission {
        Permission::Microphone if av_refused(microphone_status()) => {
            tauri_plugin_opener::open_url(MICROPHONE_SETTINGS_URI, None::<&str>).map_err(|e| e.to_string())
        }
        Permission::Microphone => tcc::request_microphone_permission().await,
        Permission::Accessibility => {
            tcc::request_accessibility_permission().await;
            Ok(())
        }
    }
}

/// Call `wake` after the computer woke and when the user's session became active again
/// (`NSWorkspaceDidWakeNotification`, `NSWorkspaceSessionDidBecomeActiveNotification`). The
/// notification center keeps the observations until they are removed, which the shell never does.
#[allow(unsafe_code)]
pub fn on_wake(wake: impl Fn() + Send + Sync + 'static) {
    let wake = Arc::new(wake);
    let center = NSWorkspace::sharedWorkspace().notificationCenter();
    // SAFETY: reading two immutable AppKit constants.
    let names = unsafe { [NSWorkspaceDidWakeNotification, NSWorkspaceSessionDidBecomeActiveNotification] };
    for name in names {
        let wake = wake.clone();
        let block = block2::RcBlock::new(move |_: NonNull<NSNotification>| wake());
        // SAFETY: no object filter; no queue, so the block runs on the posting thread, and it only
        // calls a `Send + Sync` closure.
        let _observer = unsafe { center.addObserverForName_object_queue_usingBlock(Some(name), None, None, &block) };
    }
}
