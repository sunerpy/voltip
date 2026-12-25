//! macOS: the icon the Finder shows for the application's bundle. The bundle is the running
//! process's, or the one Launch Services knows under the bundle identifier. An application that
//! brings no icon gets the system's picture of an application, as it does everywhere on a Mac.
//!
//! Apple's documentation lets every call here be made from any thread: `iconForFile:`,
//! `URLForApplicationWithBundleIdentifier:` and `runningApplications` say so themselves,
//! `NSRunningApplication` is thread safe, and a picture (`NSImage`) may be drawn on any thread as
//! long as only one uses it at a time (Threading Programming Guide, "Thread Safety Summary").

// The crate denies `unsafe`; the two calls that need it are marked where they are.
#![allow(unsafe_code)]

use objc2::rc::{Retained, autoreleasepool};
use objc2_app_kit::{NSImage, NSRunningApplication, NSWorkspace};
use objc2_core_graphics::{CGBitmapContextCreate, CGColorSpace, CGContext, CGImageAlphaInfo, CGImageByteOrderInfo, CGInterpolationQuality, kCGColorSpaceSRGB};
use objc2_foundation::{NSPoint, NSRect, NSSize, NSString};
use voltip_platform::foreground::from_bundle;

use crate::pixels::Pixels;
use crate::{AppIcon, ICON_SIZE, NameHint};

/// See [`crate::icon`]; `app_id` is normalised and not empty, and `window` a process id.
pub fn icon(app_id: &str, window: Option<u64>) -> Result<Option<AppIcon>, String> {
    // What AppKit answers with is autoreleased, and the calling thread may have no pool.
    autoreleasepool(|_| {
        let workspace = NSWorkspace::sharedWorkspace();
        let process = window.and_then(|process| i32::try_from(process).ok()).filter(|process| *process > 0);
        // The number of a process that has ended is given to another one.
        let running = process.and_then(NSRunningApplication::runningApplicationWithProcessIdentifier).filter(|app| is(app, app_id));
        // The id is in lower case. Bundle identifiers do not depend on the case (Apple's
        // documentation of CFBundleIdentifier); the running applications are the way round a
        // lookup that does.
        let bundle = running
            .and_then(|app| bundle(&app))
            .or_else(|| workspace.URLForApplicationWithBundleIdentifier(&NSString::from_str(app_id)).and_then(|url| url.path()))
            .or_else(|| workspace.runningApplications().iter().find(|app| is(app, app_id)).and_then(|app| bundle(&app)));
        match bundle {
            Some(bundle) => Ok(drawn(&workspace.iconForFile(&bundle))?.into_icon()),
            None => Ok(None),
        }
    })
}

/// See [`crate::display_name`]: the foreground probe has the application's own name already.
pub fn display_name(_app_id: &str, _hint: NameHint<'_>) -> Option<String> {
    None
}

fn is(app: &NSRunningApplication, app_id: &str) -> bool {
    let id = app.bundleIdentifier().map(|id| id.to_string());
    from_bundle(id.as_deref(), None).is_some_and(|identity| identity.app_id == app_id)
}

/// The path of the application's bundle.
fn bundle(app: &NSRunningApplication) -> Option<Retained<NSString>> {
    app.bundleURL()?.path()
}

/// `image` drawn at [`ICON_SIZE`], from the picture in it that suits that size.
fn drawn(image: &NSImage) -> Result<Pixels, String> {
    let side = ICON_SIZE as usize;
    let mut place = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(f64::from(ICON_SIZE), f64::from(ICON_SIZE)));
    // SAFETY: `place` is a local, and there are no hints whose type could be wrong.
    let picture = unsafe { image.CGImageForProposedRect_context_hints(&raw mut place, None, None) }.ok_or("the icon has no picture")?;
    let mut rgba = vec![0u8; side * side * 4];
    // SAFETY: a constant of Core Graphics.
    let colours = CGColorSpace::with_name(Some(unsafe { kCGColorSpaceSRGB }));
    // Red first in memory, multiplied by the alpha: a bitmap context has no straight format.
    let format = CGImageAlphaInfo::PremultipliedLast.0 | CGImageByteOrderInfo::Order32Big.0;
    // SAFETY: `rgba` holds `side` rows of `side` pixels of four bytes, and is neither touched nor
    // moved until the context is gone.
    let context = unsafe { CGBitmapContextCreate(rgba.as_mut_ptr().cast(), side, side, 8, side * 4, colours.as_deref(), format) }
        .ok_or("no bitmap to draw the icon into")?;
    CGContext::set_interpolation_quality(Some(&context), CGInterpolationQuality::High);
    CGContext::draw_image(Some(&context), place, Some(&picture));
    drop(context);
    Pixels::from_premultiplied_rgba(ICON_SIZE, ICON_SIZE, &rgba).ok_or_else(|| "the icon's bitmap has another size".into())
}
