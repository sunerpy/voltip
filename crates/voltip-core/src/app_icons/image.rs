//! What an icon's file must be before it is kept or handed to the interface: a small PNG, or an SVG
//! document. The bytes come from other programs' files, so the size and the format are checked
//! every time, when one is kept and when it is read back.

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;

use super::{AppIcon, IconFormat};

/// The largest PNG kept.
pub const MAX_PNG_BYTES: usize = 64 * 1024;
/// The largest SVG document kept.
pub const MAX_SVG_BYTES: usize = 256 * 1024;
/// The longest side of a PNG: a few kilobytes can claim to be an image that fills the memory.
pub const MAX_PNG_SIDE: u32 = 256;

const PNG_SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";
/// The chunk a complete PNG ends with.
const PNG_END: &[u8] = b"\0\0\0\0IEND\xae\x42\x60\x82";

impl IconFormat {
    /// The largest file of this format.
    pub(super) fn max_bytes(self) -> usize {
        match self {
            Self::Png => MAX_PNG_BYTES,
            Self::Svg => MAX_SVG_BYTES,
        }
    }
}

/// Whether `icon` is what its format says, within the limits.
pub(super) fn is_usable(icon: &AppIcon) -> bool {
    icon.bytes.len() <= icon.format.max_bytes()
        && match icon.format {
            IconFormat::Png => is_png(&icon.bytes),
            IconFormat::Svg => std::str::from_utf8(&icon.bytes).is_ok_and(is_svg),
        }
}

/// `icon` as the address of an `<img>`.
pub(super) fn data_url(icon: &AppIcon) -> String {
    format!("data:{};base64,{}", icon.format.mime(), STANDARD.encode(&icon.bytes))
}

/// A whole PNG with sides of 1 to [`MAX_PNG_SIDE`] pixels.
fn is_png(bytes: &[u8]) -> bool {
    let Some(header) = bytes.strip_prefix(PNG_SIGNATURE).and_then(|rest| rest.strip_prefix(b"\0\0\0\x0dIHDR")) else { return false };
    let side = |at: usize| header.get(at..at + 4).and_then(|b| b.try_into().ok()).map(u32::from_be_bytes);
    let fits = |side: Option<u32>| side.is_some_and(|px| (1..=MAX_PNG_SIDE).contains(&px));
    fits(side(0)) && fits(side(4)) && bytes.ends_with(PNG_END)
}

/// A document whose root element is `<svg>`, after what may stand before it.
fn is_svg(text: &str) -> bool {
    let mut rest = text.trim_start_matches('\u{feff}').trim_start();
    loop {
        let after = if let Some(inside) = rest.strip_prefix("<?") {
            inside.split_once("?>").map(|(_, after)| after)
        } else if let Some(inside) = rest.strip_prefix("<!--") {
            inside.split_once("-->").map(|(_, after)| after)
        } else if let Some(inside) = rest.strip_prefix("<!DOCTYPE") {
            after_doctype(inside)
        } else {
            break;
        };
        let Some(after) = after else { return false };
        rest = after.trim_start();
    }
    let Some(root) = rest.strip_prefix('<') else { return false };
    let name = root.split(|c: char| c.is_whitespace() || c == '>' || c == '/').next().unwrap_or_default();
    // The namespace may have a prefix: `<svg:svg xmlns:svg="…">`.
    root.len() > name.len() && name.rsplit(':').next() == Some("svg")
}

/// What follows a document type declaration, whose `[…]` and quoted texts may hold a `>`.
fn after_doctype(inside: &str) -> Option<&str> {
    let mut quote = None;
    let mut subset = false;
    for (at, c) in inside.char_indices() {
        match (quote, c) {
            (Some(open), _) => {
                if c == open {
                    quote = None;
                }
            }
            (None, '"' | '\'') => quote = Some(c),
            (None, '[') => subset = true,
            (None, ']') => subset = false,
            (None, '>') if !subset => return inside.get(at + 1..),
            _ => {}
        }
    }
    None
}
