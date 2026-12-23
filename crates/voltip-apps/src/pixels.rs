//! From an icon as a system hands it over to the PNG that is shown: the pixel layouts of a Windows
//! bitmap, of a Windows icon with a mask, of a Core Graphics bitmap and of an X11 window property
//! become straight RGBA, a large picture is scaled down to [`ICON_SIZE`] and a narrow one centred
//! in a square, and the result is encoded. Pure functions; the bytes come from other programs, so
//! every size is checked before anything is allocated.

use crate::{AppIcon, ICON_SIZE, IconFormat, MAX_PNG_BYTES};

/// The longest side of a picture that is read. Icons go up to 1024.
pub const MAX_SIDE: u32 = 2048;
/// The largest PNG file that is read.
pub const MAX_PNG_FILE: u64 = 8 * 1024 * 1024;

/// A picture: straight RGBA, 8 bits a channel, the top row first. Never empty, and never longer
/// than [`MAX_SIDE`] on a side.
#[derive(Clone, PartialEq, Eq)]
pub struct Pixels {
    width: u32,
    height: u32,
    rgba: Vec<u8>,
}

impl std::fmt::Debug for Pixels {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Pixels({}x{})", self.width, self.height)
    }
}

/// The number of pixels in `width` × `height`, when a picture of that size is read at all.
pub fn pixel_count(width: u32, height: u32) -> Option<usize> {
    let sides = 1..=MAX_SIDE;
    (sides.contains(&width) && sides.contains(&height)).then_some(width as usize * height as usize)
}

/// Which of several sizes of one icon to use: the smallest that is at least [`ICON_SIZE`] on its
/// longer side, or else the largest. Sizes that are not read at all do not count.
pub fn best_size(sizes: &[(u32, u32)]) -> Option<usize> {
    let known = sizes.iter().enumerate().filter(|(_, (w, h))| pixel_count(*w, *h).is_some()).map(|(index, (w, h))| (*w.max(h), index));
    let large = known.clone().filter(|(side, _)| *side >= ICON_SIZE).min();
    large.or_else(|| known.max_by_key(|(side, index)| (*side, usize::MAX - index))).map(|(_, index)| index)
}

impl Pixels {
    /// `rgba` as a picture; `None` when it is not `width` × `height` pixels or the size is out of
    /// bounds.
    pub fn new(width: u32, height: u32, rgba: Vec<u8>) -> Option<Self> {
        (rgba.len() == pixel_count(width, height)? * 4).then_some(Self { width, height, rgba })
    }

    pub fn width(&self) -> u32 {
        self.width
    }

    pub fn height(&self) -> u32 {
        self.height
    }

    pub fn rgba(&self) -> &[u8] {
        &self.rgba
    }

    /// The pixel at `x`, `y` (inside the picture).
    pub fn at(&self, x: u32, y: u32) -> [u8; 4] {
        let start = (y as usize * self.width as usize + x as usize) * 4;
        [self.rgba[start], self.rgba[start + 1], self.rgba[start + 2], self.rgba[start + 3]]
    }

    /// A 32-bit Windows bitmap with an alpha channel, blue first, top row first. The colours are
    /// taken as they are: neither an icon's nor the shell's own pictures of applications have been
    /// multiplied by their alpha (many of their pixels have a colour above it).
    pub fn from_bgra(width: u32, height: u32, bgra: &[u8]) -> Option<Self> {
        Self::new(width, height, four(bgra).flat_map(|[b, g, r, a]| [*r, *g, *b, *a]).collect())
    }

    /// A 32-bit premultiplied bitmap, red first, top row first.
    pub fn from_premultiplied_rgba(width: u32, height: u32, rgba: &[u8]) -> Option<Self> {
        let straight = four(rgba).flat_map(|[r, g, b, a]| [unmultiply(*r, *a), unmultiply(*g, *a), unmultiply(*b, *a), *a]).collect();
        Self::new(width, height, straight)
    }

    /// The two bitmaps of a Windows icon, both 32-bit, blue first, top row first: the colours, and
    /// the mask, white where the icon is see-through. An icon made before icons had an alpha
    /// channel has none in its colours (every alpha is 0) and is cut out by the mask; a newer
    /// icon's own alpha counts, and the mask is not read.
    pub fn from_icon(width: u32, height: u32, bgra: &[u8], mask: &[u8]) -> Option<Self> {
        if four(bgra).any(|p| p[3] != 0) {
            return Self::from_bgra(width, height, bgra);
        }
        if mask.len() != bgra.len() {
            return None;
        }
        let cut: Vec<u8> = four(bgra).zip(four(mask)).flat_map(|([b, g, r, _], m)| [*b, *g, *r, if m[0] == 0 { u8::MAX } else { 0 }]).collect();
        Self::from_bgra(width, height, &cut)
    }

    /// One picture of an X11 `_NET_WM_ICON`: 32-bit words, alpha in the highest byte and blue in
    /// the lowest, not premultiplied.
    pub fn from_argb_words(width: u32, height: u32, words: &[u32]) -> Option<Self> {
        let rgba = words
            .iter()
            .flat_map(|w| {
                let [a, r, g, b] = w.to_be_bytes();
                [r, g, b, a]
            })
            .collect();
        Self::new(width, height, rgba)
    }

    /// A PNG file of any colour type and depth, at most [`MAX_SIDE`] on a side.
    pub fn decode_png(bytes: &[u8]) -> Option<Self> {
        let mut decoder = png::Decoder::new_with_limits(std::io::Cursor::new(bytes), png::Limits { bytes: 32 * 1024 * 1024 });
        // Palettes and low depths become 8 bits a channel, and every picture gets an alpha.
        decoder.set_transformations(png::Transformations::normalize_to_color8() | png::Transformations::ALPHA);
        let mut reader = decoder.read_info().ok()?;
        let (width, height) = reader.info().size();
        let count = pixel_count(width, height)?;
        let mut buffer = vec![0; reader.output_buffer_size()?];
        let frame = reader.next_frame(&mut buffer).ok()?;
        if (frame.width, frame.height) != (width, height) {
            return None;
        }
        let rgba = match frame.color_type {
            png::ColorType::Rgba => buffer.get(..count * 4)?.to_vec(),
            png::ColorType::GrayscaleAlpha => buffer.get(..count * 2)?.as_chunks().0.iter().flat_map(|[grey, a]| [*grey, *grey, *grey, *a]).collect(),
            _ => return None,
        };
        Self::new(width, height, rgba)
    }

    /// Nothing of the picture shows.
    pub fn is_blank(&self) -> bool {
        four(&self.rgba).all(|p| p[3] == 0)
    }

    /// The picture as it is shown: at most [`ICON_SIZE`] on a side (a smaller one keeps its size,
    /// because enlarging only blurs it), and square, with see-through margins where it is not.
    pub fn to_tile(&self) -> Self {
        let long = self.width.max(self.height);
        let scaled = if long > ICON_SIZE {
            let side = |n: u32| ((u64::from(n) * u64::from(ICON_SIZE) + u64::from(long) / 2) / u64::from(long)).max(1) as u32;
            self.scaled_down(side(self.width), side(self.height))
        } else {
            self.clone()
        };
        scaled.squared()
    }

    /// Every new pixel is the average of the old ones it covers, weighted by how much of each it
    /// covers and by their alpha, so that the colour of a see-through pixel does not bleed into an
    /// edge. `width` and `height` are at most the picture's.
    fn scaled_down(&self, width: u32, height: u32) -> Self {
        // Premultiplied rows, scaled across first.
        let mut across = vec![0f32; width as usize * self.height as usize * 4];
        let columns = spans(self.width, width);
        for (from, to) in self.rgba.chunks_exact(self.width as usize * 4).zip(across.chunks_exact_mut(width as usize * 4)) {
            for (span, out) in columns.iter().zip(to.as_chunks_mut::<4>().0) {
                for (index, weight) in span {
                    let p = &from[index * 4..index * 4 + 4];
                    let alpha = f32::from(p[3]) * weight;
                    for channel in 0..3 {
                        out[channel] += f32::from(p[channel]) * alpha;
                    }
                    out[3] += alpha;
                }
            }
        }
        let mut rgba = Vec::with_capacity(width as usize * height as usize * 4);
        let row = width as usize * 4;
        for span in spans(self.height, height) {
            let mut sums = vec![0f32; row];
            for (index, weight) in span {
                for (sum, value) in sums.iter_mut().zip(&across[index * row..(index + 1) * row]) {
                    *sum += value * weight;
                }
            }
            for p in sums.as_chunks::<4>().0 {
                let colour = |c: f32| if p[3] > 0.0 { (c / p[3]).round().clamp(0.0, 255.0) as u8 } else { 0 };
                rgba.extend([colour(p[0]), colour(p[1]), colour(p[2]), p[3].round().clamp(0.0, 255.0) as u8]);
            }
        }
        Self { width, height, rgba }
    }

    /// The picture in the middle of a see-through square.
    fn squared(self) -> Self {
        let side = self.width.max(self.height);
        if self.width == self.height {
            return self;
        }
        let (left, top) = (((side - self.width) / 2) as usize, ((side - self.height) / 2) as usize);
        let (from, to) = (self.width as usize * 4, side as usize * 4);
        let mut rgba = vec![0; to * side as usize];
        for (row, pixels) in self.rgba.chunks_exact(from).enumerate() {
            let start = (top + row) * to + left * 4;
            rgba[start..start + from].copy_from_slice(pixels);
        }
        Self { width: side, height: side, rgba }
    }

    /// The picture as a PNG file.
    pub fn encode_png(&self) -> Option<Vec<u8>> {
        let mut bytes = Vec::new();
        let mut encoder = png::Encoder::new(&mut bytes, self.width, self.height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().ok()?;
        writer.write_image_data(&self.rgba).ok()?;
        writer.finish().ok()?;
        Some(bytes)
    }

    /// The picture as an application's icon; `None` when nothing of it shows.
    pub fn into_icon(self) -> Option<AppIcon> {
        if self.is_blank() {
            return None;
        }
        let bytes = self.to_tile().encode_png()?;
        (bytes.len() <= MAX_PNG_BYTES).then_some(AppIcon { format: IconFormat::Png, bytes })
    }
}

/// The pixels in `bytes`, four bytes each.
fn four(bytes: &[u8]) -> impl Iterator<Item = &[u8; 4]> {
    bytes.as_chunks().0.iter()
}

/// `c` without the `alpha` it was multiplied by.
fn unmultiply(c: u8, alpha: u8) -> u8 {
    if alpha == 0 { 0 } else { ((u32::from(c) * 255 + u32::from(alpha) / 2) / u32::from(alpha)).min(255) as u8 }
}

/// For every one of `new` positions, the `old` ones it covers and the part of it each fills.
fn spans(old: u32, new: u32) -> Vec<Vec<(usize, f32)>> {
    let step = f64::from(old) / f64::from(new);
    (0..new)
        .map(|n| {
            let (start, end) = (f64::from(n) * step, (f64::from(n) + 1.0) * step);
            (start as u32..(end.ceil() as u32).min(old))
                .map(|o| (o as usize, ((end.min(f64::from(o) + 1.0) - start.max(f64::from(o))) / step) as f32))
                .filter(|(_, weight)| *weight > 0.0)
                .collect()
        })
        .collect()
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use super::*;

    const RED: [u8; 4] = [255, 0, 0, 255];
    const CLEAR: [u8; 4] = [0, 0, 0, 0];

    fn filled(width: u32, height: u32, pixel: [u8; 4]) -> Pixels {
        Pixels::new(width, height, pixel.repeat(width as usize * height as usize)).unwrap()
    }

    #[test]
    fn a_picture_has_the_size_it_says_and_no_side_out_of_bounds() {
        assert_eq!(format!("{:?}", Pixels::new(2, 3, vec![0; 24]).unwrap()), "Pixels(2x3)");
        assert!(Pixels::new(2, 3, vec![0; 23]).is_none(), "too short");
        assert!(Pixels::new(2, 3, vec![0; 28]).is_none(), "too long");
        assert!(Pixels::new(0, 3, vec![]).is_none(), "no width");
        assert!(Pixels::new(3, 0, vec![]).is_none(), "no height");
        assert_eq!(pixel_count(MAX_SIDE, 1), Some(MAX_SIDE as usize));
        assert_eq!(pixel_count(MAX_SIDE + 1, 1), None);
        assert_eq!(pixel_count(u32::MAX, u32::MAX), None, "no overflow");
    }

    #[test]
    fn the_smallest_size_that_is_large_enough_is_used() {
        for (sizes, want) in [
            (&[(16, 16), (256, 256), (64, 64), (128, 128)][..], Some(2)),
            (&[(16, 16), (48, 48), (32, 32), (48, 48)], Some(1)),
            (&[(96, 20), (72, 72)], Some(1)),
            (&[(0, 64), (100_000, 100_000), (8, 8)], Some(2)),
            (&[(0, 0)], None),
            (&[], None),
        ] {
            assert_eq!(best_size(sizes), want, "{sizes:?}");
        }
    }

    /// Windows' bitmaps are blue first and straight, and Core Graphics' red first and multiplied by
    /// their alpha; what is shown is red first and straight.
    #[test]
    fn the_bitmaps_of_windows_and_macos_become_straight_rgba() {
        let bgra = [0, 0, 200, 100, 255, 0, 0, 255, 0, 0, 0, 0];
        let pixels = Pixels::from_bgra(3, 1, &bgra).unwrap();
        assert_eq!((pixels.at(0, 0), pixels.at(1, 0), pixels.at(2, 0)), ([200, 0, 0, 100], [0, 0, 255, 255], CLEAR));
        assert!(Pixels::from_bgra(3, 2, &bgra).is_none(), "fewer pixels than the size says");
        let premultiplied = [128, 64, 0, 128, 0, 0, 255, 255, 0, 0, 0, 0, 90, 0, 0, 60];
        let pixels = Pixels::from_premultiplied_rgba(4, 1, &premultiplied).unwrap();
        assert_eq!((pixels.at(0, 0), pixels.at(1, 0), pixels.at(2, 0), pixels.at(3, 0)), ([255, 128, 0, 128], [0, 0, 255, 255], CLEAR, [255, 0, 0, 60]));
        // The last one's colour is above its alpha, which no such bitmap should have.
        assert!(Pixels::from_premultiplied_rgba(1, 1, &premultiplied).is_none(), "more pixels than the size says");
    }

    /// An icon from before icons had an alpha channel is cut out by its mask instead of showing as
    /// a black square; a newer one is not cut a second time.
    #[test]
    fn an_icon_without_an_alpha_channel_is_cut_out_by_its_mask() {
        let colours = [10, 20, 30, 0, 0, 0, 0, 0];
        let mask = [0, 0, 0, 0, 255, 255, 255, 0];
        let pixels = Pixels::from_icon(2, 1, &colours, &mask).unwrap();
        assert_eq!((pixels.at(0, 0), pixels.at(1, 0)), ([30, 20, 10, 255], CLEAR));
        let newer = [10, 20, 30, 40, 0, 0, 0, 0];
        let pixels = Pixels::from_icon(2, 1, &newer, &[255; 8]).unwrap();
        assert_eq!((pixels.at(0, 0), pixels.at(1, 0)), ([30, 20, 10, 40], CLEAR), "its own alpha counts");
        assert!(Pixels::from_icon(2, 1, &colours, &mask[..4]).is_none(), "a mask of another size");
    }

    #[test]
    fn an_x11_icon_is_alpha_first() {
        let pixels = Pixels::from_argb_words(2, 1, &[0x8011_2233, 0xff00_00ff]).unwrap();
        assert_eq!((pixels.at(0, 0), pixels.at(1, 0)), ([0x11, 0x22, 0x33, 0x80], [0, 0, 255, 255]));
        assert!(Pixels::from_argb_words(2, 2, &[0; 3]).is_none());
    }

    #[test]
    fn a_large_picture_is_scaled_down_and_a_small_one_keeps_its_size() {
        for side in [65, 96, 128, 256, 1000] {
            let tile = filled(side, side, RED).to_tile();
            assert_eq!((tile.width(), tile.height()), (64, 64), "{side}");
            assert!(four(tile.rgba()).all(|p| *p == RED), "{side}: one colour stays that colour");
        }
        for side in [1, 16, 48, 64] {
            assert_eq!(filled(side, side, RED).to_tile(), filled(side, side, RED), "{side}");
        }
    }

    #[test]
    fn a_picture_that_is_not_square_is_centred() {
        let tile = filled(128, 64, RED).to_tile();
        assert_eq!((tile.width(), tile.height()), (64, 64));
        assert_eq!((tile.at(0, 15), tile.at(0, 16), tile.at(63, 47), tile.at(63, 48)), (CLEAR, RED, RED, CLEAR));
        let tile = filled(10, 21, RED).to_tile();
        assert_eq!((tile.width(), tile.height()), (21, 21), "a small one is not enlarged");
        assert_eq!((tile.at(4, 0), tile.at(5, 0), tile.at(14, 20), tile.at(15, 20)), (CLEAR, RED, RED, CLEAR));
        let tile = filled(MAX_SIDE, 1, RED).to_tile();
        assert_eq!((tile.width(), tile.at(0, 31)), (64, RED), "a line stays a pixel high");
    }

    /// The colour stored in a see-through pixel is meaningless (black in a Windows bitmap, white
    /// in many PNG files) and must not show at the edges.
    #[test]
    fn see_through_pixels_do_not_colour_the_edges() {
        let white_hole = [255, 255, 255, 0];
        let row: Vec<u8> = (0..128).flat_map(|x| if x % 2 == 0 { RED } else { white_hole }).collect();
        let tile = Pixels::new(128, 128, row.repeat(128)).unwrap().to_tile();
        assert!(four(tile.rgba()).all(|p| *p == [255, 0, 0, 128]), "half as opaque, and still red");
    }

    #[test]
    fn a_picture_survives_the_png_file() {
        let rgba: Vec<u8> = (0..64 * 64 * 4).map(|n| (n * 7 % 251) as u8).collect();
        let pixels = Pixels::new(64, 64, rgba).unwrap();
        let png = pixels.encode_png().unwrap();
        assert_eq!(Pixels::decode_png(&png).unwrap(), pixels);
    }

    fn png_of(width: u32, height: u32, colour: png::ColorType, depth: png::BitDepth, palette: Option<&[u8]>, data: &[u8]) -> Vec<u8> {
        let mut bytes = Vec::new();
        let mut encoder = png::Encoder::new(&mut bytes, width, height);
        encoder.set_color(colour);
        encoder.set_depth(depth);
        if let Some(palette) = palette {
            encoder.set_palette(palette.to_vec());
            encoder.set_trns(vec![255, 0]);
        }
        let mut writer = encoder.write_header().unwrap();
        writer.write_image_data(data).unwrap();
        writer.finish().unwrap();
        bytes
    }

    #[test]
    fn every_kind_of_png_is_read() {
        use png::{BitDepth, ColorType};
        let grey = png_of(2, 1, ColorType::Grayscale, BitDepth::Eight, None, &[0, 200]);
        assert_eq!(Pixels::decode_png(&grey).unwrap().rgba(), [0, 0, 0, 255, 200, 200, 200, 255]);
        let rgb16 = png_of(1, 1, ColorType::Rgb, BitDepth::Sixteen, None, &[1, 0, 2, 0, 3, 0]);
        assert_eq!(Pixels::decode_png(&rgb16).unwrap().rgba(), [1, 2, 3, 255]);
        let palette = png_of(2, 1, ColorType::Indexed, BitDepth::One, Some(&[9, 8, 7, 1, 1, 1]), &[0b0100_0000]);
        assert_eq!(Pixels::decode_png(&palette).unwrap().rgba(), [9, 8, 7, 255, 1, 1, 1, 0]);
    }

    /// Damaged files are no picture, and none of them panics or takes much memory.
    #[test]
    fn a_damaged_or_oversized_png_is_no_picture() {
        let good = filled(64, 64, RED).encode_png().unwrap();
        for cut in 0..good.len() {
            let _ = Pixels::decode_png(&good[..cut]);
        }
        assert!(Pixels::decode_png(&good[..good.len() / 2]).is_none());
        for at in 0..good.len() {
            let mut damaged = good.clone();
            damaged[at] ^= 0xff;
            let _ = Pixels::decode_png(&damaged);
        }
        assert!(Pixels::decode_png(b"").is_none());
        assert!(Pixels::decode_png(b"<svg/>").is_none());
        // The size in the header is read before the pixels are: 100 000 on a side, and over the bound.
        for side in [100_000u32, MAX_SIDE + 1] {
            let mut huge = good.clone();
            huge[16..20].copy_from_slice(&side.to_be_bytes());
            let crc = crc32(&huge[12..29]);
            huge[29..33].copy_from_slice(&crc.to_be_bytes());
            assert!(Pixels::decode_png(&huge).is_none(), "{side}");
        }
    }

    /// PNG's checksum, for a header a test changes.
    fn crc32(bytes: &[u8]) -> u32 {
        !bytes.iter().fold(!0u32, |crc, &b| (0..8).fold(crc ^ u32::from(b), |c, _| if c & 1 == 1 { (c >> 1) ^ 0xedb8_8320 } else { c >> 1 }))
    }

    /// The worst picture there is, noise, still fits the bound of a stored icon.
    #[test]
    fn an_icon_is_a_small_png() {
        let mut state = 1u32;
        let noise: Vec<u8> = (0..256 * 256 * 4)
            .map(|_| {
                state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                (state >> 24) as u8
            })
            .collect();
        let small: Vec<u8> = noise[..64 * 64 * 4].to_vec();
        for pixels in [Pixels::new(256, 256, noise).unwrap(), Pixels::new(64, 64, small).unwrap()] {
            let icon = pixels.into_icon().unwrap();
            assert_eq!(icon.format, IconFormat::Png);
            assert!(icon.bytes.len() <= MAX_PNG_BYTES, "{}", icon.bytes.len());
            assert_eq!(Pixels::decode_png(&icon.bytes).unwrap().width(), ICON_SIZE);
        }
        assert_eq!(filled(64, 64, [255, 255, 255, 0]).into_icon(), None, "nothing to see is no icon");
    }
}
