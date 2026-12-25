//! Whether a file is an SVG picture the webview can draw as it is. The webview loads it as an
//! image, where it runs no script and fetches nothing; what is checked here is that it is one, of
//! a bounded size.

use crate::{AppIcon, IconFormat, MAX_SVG_BYTES};

/// `bytes` as an icon, when they are an SVG document of at most [`MAX_SVG_BYTES`]. A compressed one
/// (`.svgz`) is not: an image in a `data:` address has no header to say so.
pub fn icon(bytes: Vec<u8>) -> Option<AppIcon> {
    (bytes.len() <= MAX_SVG_BYTES && is_svg(&bytes)).then_some(AppIcon { format: IconFormat::Svg, bytes })
}

/// The document's first element is `svg`, after what may stand before it: a byte order mark, the
/// XML declaration, comments, processing instructions and a document type. A document type that
/// declares entities is refused, because they can make a small file expand without end.
fn is_svg(bytes: &[u8]) -> bool {
    let Ok(text) = std::str::from_utf8(bytes) else { return false };
    let mut rest = text.trim_start_matches('\u{feff}');
    loop {
        rest = rest.trim_start();
        let after = if let Some(comment) = rest.strip_prefix("<!--") {
            comment.split_once("-->")
        } else if let Some(instruction) = rest.strip_prefix("<?") {
            instruction.split_once("?>")
        } else if let Some(kind) = rest.strip_prefix("<!DOCTYPE") {
            match kind.find(['[', '>']) {
                Some(at) if kind[at..].starts_with('[') => {
                    kind[at..].split_once(']').filter(|(subset, _)| !subset.contains("<!ENTITY")).and_then(|(_, end)| end.split_once('>'))
                }
                _ => kind.split_once('>'),
            }
        } else {
            break;
        };
        let Some((_, after)) = after else { return false };
        rest = after;
    }
    let Some(tag) = rest.strip_prefix('<') else { return false };
    let name = tag.split(|c: char| c.is_whitespace() || matches!(c, '>' | '/')).next().unwrap_or_default();
    // The rest of the document has to be there: an unfinished file draws nothing.
    name.rsplit(':').next() == Some("svg") && rest.trim_end().ends_with('>') && rest.len() > name.len() + 2
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_svg_document_is_an_icon_as_it_is() {
        for text in [
            "<svg/>",
            "<svg xmlns=\"http://www.w3.org/2000/svg\"><path d=\"M0 0\"/></svg>\n",
            "\u{feff}<?xml version=\"1.0\"?>\n<!-- made by <svg> -->\n<!DOCTYPE svg PUBLIC \"-//W3C//DTD SVG 1.1//EN\" \"svg11.dtd\">\n<svg\nwidth=\"1\"></svg>",
            "<!DOCTYPE svg [ <!ATTLIST svg a CDATA #IMPLIED> ]><svg></svg>",
            "<svg:svg xmlns:svg=\"http://www.w3.org/2000/svg\"></svg:svg>",
        ] {
            let icon = icon(text.as_bytes().to_vec());
            assert_eq!(icon.map(|i| (i.format, i.bytes)), Some((IconFormat::Svg, text.as_bytes().to_vec())), "{text:?}");
        }
    }

    #[test]
    fn anything_else_is_not() {
        for bytes in [
            &b""[..],
            b"svg",
            b"<",
            b"<svg",
            b"<svg width=\"1\"",
            b"<html><svg/></html>",
            b"<svgfoo/>",
            b"<!-- <svg/>",
            b"<?xml <svg/>",
            b"<!DOCTYPE svg",
            b"<!DOCTYPE svg [ <!ELEMENT a ANY>",
            b"<!DOCTYPE svg [ <!ENTITY a \"aaaa\"> ]><svg>&a;</svg>",
            b"\x1f\x8b\x08\x00compressed",
            b"\x89PNG\r\n\x1a\n",
            b"\xff\xfe<\x00s\x00v\x00g\x00",
        ] {
            assert!(!is_svg(bytes), "{:?}", String::from_utf8_lossy(bytes));
        }
        let mut large = b"<svg>".to_vec();
        large.resize(MAX_SVG_BYTES - 6, b' ');
        large.extend(b"</svg>");
        assert!(icon(large.clone()).is_some());
        large.push(b' ');
        assert!(icon(large).is_none(), "over the bound");
    }
}
