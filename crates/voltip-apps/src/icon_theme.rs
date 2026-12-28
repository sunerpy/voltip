//! From the `Icon` of a desktop file to a picture (Icon Theme Specification,
//! <https://specifications.freedesktop.org/icon-theme-spec/latest/>): the file it names, or the
//! files of that name in the user's icon theme, the themes it inherits from, `hicolor` (where
//! applications install their own) and the directories without a theme.
//!
//! The specification looks a size up; what is wanted here is the picture that looks best at
//! [`ICON_SIZE`]: a PNG of at least that size, the smallest first, then an SVG, and only when no
//! theme has either the largest of the small PNG files. An `.xpm` is not read.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use crate::desktop_entry::{pairs, read_bounded};
use crate::pixels::{MAX_PNG_FILE, Pixels};
use crate::{AppIcon, ICON_SIZE, MAX_SVG_BYTES, svg};

/// The theme every other one falls back on.
const HICOLOR: &str = "hicolor";
/// Themes most desktops install, for an icon only they have.
const COMMON: [&str; 4] = ["Adwaita", "Yaru", "breeze", "gnome"];
/// The largest `index.theme` read.
const MAX_THEME_FILE: u64 = 1024 * 1024;
/// Directories of one theme.
const MAX_DIRECTORIES: usize = 1024;
/// Themes looked in for the ones the user chose and their parents.
const MAX_THEMES: usize = 16;
/// Picture files opened for one icon.
const MAX_TRIES: usize = 12;
/// Names that mean "a program", which is no application's own icon.
const GENERIC: [&str; 4] = ["application-x-executable", "application-default-icon", "applications-other", "exec"];

/// A directory of a theme that may hold application icons.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Directory {
    /// Below the theme's own directory (`48x48/apps`).
    path: String,
    /// The size of its pictures in pixels: the nominal size times the scale.
    pixels: u32,
}

/// What an `index.theme` says.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
struct Theme {
    directories: Vec<Directory>,
    inherits: Vec<String>,
}

/// A theme's name is a directory name, never a path.
fn plain_name(name: &str) -> bool {
    !name.is_empty() && !name.contains(['/', '\\', '\0']) && !name.starts_with('.')
}

/// A directory of a theme stays below it.
fn plain_path(path: &str) -> bool {
    !path.is_empty() && path.split('/').all(plain_name)
}

impl Theme {
    /// Reads an `index.theme`. Directories for other things than applications (`Context`) are left
    /// out unless their path says otherwise; one that does not say a size is left out.
    fn parse(text: &str) -> Self {
        let mut theme = Self::default();
        let mut listed = HashSet::new();
        for (key, value) in pairs(text, "Icon Theme") {
            let list = value.split(',').map(str::trim);
            match key {
                "Inherits" => theme.inherits = list.filter(|name| plain_name(name)).take(MAX_THEMES).map(str::to_owned).collect(),
                "Directories" | "ScaledDirectories" => listed.extend(list.filter(|path| plain_path(path)).take(MAX_DIRECTORIES)),
                _ => {}
            }
        }
        // One pass over the groups: looking each directory's up separately would read the file
        // once for every directory.
        let mut group: Option<(&str, u32, u32, bool)> = None;
        let mut close = |group: Option<(&str, u32, u32, bool)>| {
            if let Some((path, size @ 1.., scale, true)) = group
                && theme.directories.len() < MAX_DIRECTORIES
            {
                theme.directories.push(Directory { path: path.to_owned(), pixels: size.saturating_mul(scale.clamp(1, 8)) });
            }
        };
        for line in text.lines().map(str::trim) {
            if let Some(name) = line.strip_prefix('[').and_then(|l| l.strip_suffix(']')) {
                close(group.take());
                group = listed.contains(name).then(|| (name, 0, 1, name.split('/').any(|part| part == "apps")));
            } else if let (Some((_, size, scale, apps)), Some((key, value))) = (group.as_mut(), line.split_once('=')) {
                match key.trim_end() {
                    "Size" => *size = value.trim().parse().unwrap_or(0),
                    "Scale" => *scale = value.trim().parse().unwrap_or(1),
                    "Context" => *apps |= value.trim() == "Applications",
                    _ => {}
                }
            }
        }
        close(group);
        theme
    }

    /// `hicolor` also where no `index.theme` describes it (the specification's own directories for
    /// applications; a system without a desktop may have the pictures and not the file).
    fn with_usual_directories(mut self) -> Self {
        for size in [16u32, 22, 24, 32, 36, 48, 64, 72, 96, 128, 192, 256, 512, 1024] {
            self.add(format!("{size}x{size}/apps"), size);
        }
        self.add("scalable/apps".to_owned(), ICON_SIZE);
        self
    }

    fn add(&mut self, path: String, pixels: u32) {
        if !self.directories.iter().any(|d| d.path == path) {
            self.directories.push(Directory { path, pixels });
        }
    }
}

/// The icon themes of a system.
#[derive(Debug)]
pub struct Themes {
    /// The directories themes are in, best first.
    bases: Vec<PathBuf>,
    /// The themes to look in, best first.
    themes: Vec<(String, Theme)>,
}

impl Themes {
    /// The themes in `bases` for a user whose theme is one of `chosen`: that one, those it
    /// inherits from, `hicolor`, and the common ones for what no other has.
    pub fn load(bases: Vec<PathBuf>, chosen: &[String]) -> Self {
        let mut themes = Self { bases, themes: Vec::new() };
        for name in chosen {
            themes.add(name, MAX_THEMES);
        }
        // Whatever the chosen ones are, hicolor is there.
        let limit = themes.themes.len() + 1 + MAX_THEMES;
        for name in [HICOLOR].into_iter().chain(COMMON) {
            themes.add(name, limit);
        }
        themes
    }

    /// Adds a theme and those it inherits from, until there are `limit` of them.
    fn add(&mut self, name: &str, limit: usize) {
        if self.themes.len() >= limit || !plain_name(name) || self.themes.iter().any(|(known, _)| known == name) {
            return;
        }
        // The first index.theme found describes the theme in every base directory.
        let text = self.bases.iter().find_map(|base| read_bounded(&base.join(name).join("index.theme"), MAX_THEME_FILE));
        let mut theme = text.map(|bytes| Theme::parse(&String::from_utf8_lossy(&bytes))).unwrap_or_default();
        if name == HICOLOR {
            theme = theme.with_usual_directories();
        }
        let parents = theme.inherits.clone();
        self.themes.push((name.to_owned(), theme));
        // hicolor comes after every theme that was chosen, not after the first that names it.
        for parent in parents.iter().filter(|parent| *parent != HICOLOR) {
            self.add(parent, limit);
        }
    }

    /// The picture for the `Icon` of a desktop file: an absolute path or a name.
    pub fn icon(&self, icon: &str) -> Option<AppIcon> {
        let path = Path::new(icon);
        if path.has_root() {
            return load(path).map(Picture::into_icon)?;
        }
        // Some files name `app.png`; the specification wants the name alone.
        let name = icon.strip_suffix(".png").or_else(|| icon.strip_suffix(".svg")).or_else(|| icon.strip_suffix(".xpm")).unwrap_or(icon);
        if !plain_name(name) || GENERIC.contains(&name) {
            return None;
        }
        let mut largest: Option<Pixels> = None;
        for file in self.files(name).into_iter().take(MAX_TRIES) {
            match load(&file) {
                Some(Picture::Drawing(drawing)) => return Some(drawing),
                Some(Picture::Bitmap(pixels)) if pixels.width().max(pixels.height()) >= ICON_SIZE => return pixels.into_icon(),
                Some(Picture::Bitmap(pixels)) if largest.as_ref().is_none_or(|best| pixels.width() > best.width()) => largest = Some(pixels),
                _ => {}
            }
        }
        largest?.into_icon()
    }

    /// The files of an icon, the one that looks best first: for each theme the large PNG files,
    /// the smallest first, then the drawings; the pictures outside the themes, whose size nothing
    /// tells; and the small PNG files, the largest first.
    fn files(&self, name: &str) -> Vec<PathBuf> {
        let mut good = Vec::new();
        let mut small = Vec::new();
        for (order, (theme, description)) in self.themes.iter().enumerate() {
            let roots: Vec<PathBuf> = self.bases.iter().map(|base| base.join(theme)).filter(|root| root.is_dir()).collect();
            for directory in &description.directories {
                for (base, root) in roots.iter().enumerate() {
                    let file = |kind: &str| Some(root.join(&directory.path).join(format!("{name}.{kind}"))).filter(|f| f.is_file());
                    if let Some(png) = file("png") {
                        if directory.pixels >= ICON_SIZE {
                            good.push((order, 0, directory.pixels, base, png));
                        } else {
                            small.push((u32::MAX - directory.pixels, order, base, png));
                        }
                    }
                    if let Some(svg) = file("svg") {
                        // Where a theme has drawings of several sizes, the larger has more detail.
                        good.push((order, 1, u32::MAX - directory.pixels, base, svg));
                    }
                }
            }
        }
        good.sort();
        small.sort();
        let outside = self.bases.iter().flat_map(|base| ["png", "svg"].map(|kind| base.join(format!("{name}.{kind}")))).filter(|f| f.is_file());
        good.into_iter().map(|(.., file)| file).chain(outside).chain(small.into_iter().map(|(.., file)| file)).collect()
    }
}

/// What a picture file holds.
enum Picture {
    Drawing(AppIcon),
    Bitmap(Pixels),
}

impl Picture {
    fn into_icon(self) -> Option<AppIcon> {
        match self {
            Self::Drawing(icon) => Some(icon),
            Self::Bitmap(pixels) => pixels.into_icon(),
        }
    }
}

/// Reads a `.png` or `.svg` file.
fn load(file: &Path) -> Option<Picture> {
    match file.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "png" => Pixels::decode_png(&read_bounded(file, MAX_PNG_FILE)?).map(Picture::Bitmap),
        "svg" => svg::icon(read_bounded(file, MAX_SVG_BYTES as u64)?).map(Picture::Drawing),
        _ => None,
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use std::fs;

    use super::*;
    use crate::IconFormat;

    const INDEX: &str = "[Icon Theme]\nName=Birch\nInherits=wood, ../evil,default\nDirectories=48x48/apps,scalable/apps,48x48/mimetypes,apps/64,../../etc\n\
        ScaledDirectories=48x48@2/apps\n\n[scalable/apps]\nSize=48\nType=Scalable\nMinSize=1\nMaxSize=256\nContext=Applications\n\n\
        [48x48/apps]\nSize=48\nContext=Applications\n[48x48@2/apps]\nSize = 48\nScale = 2\n[48x48/mimetypes]\nSize=48\nContext=MimeTypes\n\
        [apps/64]\nSize=64\n[not/listed]\nSize=64\nContext=Applications\n";

    #[test]
    fn an_index_theme_lists_the_directories_of_applications() {
        let theme = Theme::parse(INDEX);
        let directory = |path: &str, pixels| Directory { path: path.to_owned(), pixels };
        assert_eq!(theme.directories, [directory("scalable/apps", 48), directory("48x48/apps", 48), directory("48x48@2/apps", 96), directory("apps/64", 64)]);
        assert_eq!(theme.inherits, ["wood", "default"], "no path out of the icon directories");
    }

    #[test]
    fn a_damaged_index_theme_has_no_directories() {
        for text in [
            "",
            "[Icon Theme]",
            "[Icon Theme]\nDirectories=a/apps\n[a/apps]\nSize=-1\n",
            "[Icon Theme]\nDirectories=a/apps\n[a/apps]\nSize=99999999999\n",
            "[Icon Theme]\nDirectories=a/apps\n[a/apps]\n",
            "[a/apps]\nSize=48\n",
            "Directories=a/apps\n[a/apps\nSize=48",
        ] {
            assert_eq!(Theme::parse(text).directories, [], "{text:?}");
        }
        let scaled = Theme::parse("[Icon Theme]\nDirectories=a/apps\n[a/apps]\nSize=4294967295\nScale=4294967295\n");
        assert_eq!(scaled.directories[0].pixels, u32::MAX, "no overflow");
        let many = (0..MAX_DIRECTORIES + 10).map(|n| format!("{n}/apps")).collect::<Vec<_>>();
        let text = format!("[Icon Theme]\nDirectories={}\n{}", many.join(","), many.iter().map(|d| format!("[{d}]\nSize=48\n")).collect::<String>());
        assert_eq!(Theme::parse(&text).directories.len(), MAX_DIRECTORIES);
    }

    struct Tree(tempfile::TempDir);

    impl Tree {
        fn new() -> Self {
            Self(tempfile::tempdir().unwrap())
        }

        fn write(&self, file: &str, bytes: &[u8]) -> PathBuf {
            let file = self.0.path().join(file);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(&file, bytes).unwrap();
            file
        }

        /// A PNG whose colour tells it from the others.
        fn png(&self, file: &str, side: u32, red: u8) -> PathBuf {
            let pixels = Pixels::new(side, side, [red, 0, 0, 255].repeat((side * side) as usize)).unwrap();
            self.write(file, &pixels.encode_png().unwrap())
        }

        fn themes(&self, chosen: &[&str]) -> Themes {
            let bases = ["home/icons", "share/icons", "share/pixmaps"].map(|b| self.0.path().join(b)).to_vec();
            Themes::load(bases, &chosen.iter().map(|&c| c.to_owned()).collect::<Vec<_>>())
        }
    }

    /// The colour and the side of a PNG icon; the text of an SVG.
    fn seen(icon: Option<AppIcon>) -> Option<(u8, u32)> {
        let icon = icon?;
        if icon.format == IconFormat::Svg {
            return Some((0, String::from_utf8(icon.bytes).unwrap().len() as u32));
        }
        let pixels = Pixels::decode_png(&icon.bytes).unwrap();
        Some((pixels.at(0, 0)[0], pixels.width()))
    }

    const SVG: &[u8] = b"<svg></svg>";
    const DRAWING: Option<(u8, u32)> = Some((0, 11));

    #[test]
    fn a_large_png_is_better_than_a_drawing_and_a_drawing_better_than_a_small_png() {
        let tree = Tree::new();
        tree.png("share/icons/hicolor/48x48/apps/app.png", 48, 48);
        let themes = tree.themes(&[]);
        assert_eq!(seen(themes.icon("app")), Some((48, 48)), "all there is, at its own size");
        tree.png("share/icons/hicolor/32x32/apps/app.png", 32, 32);
        assert_eq!(seen(themes.icon("app")), Some((48, 48)), "the largest of the small ones");
        tree.write("share/icons/hicolor/scalable/apps/app.svg", SVG);
        assert_eq!(seen(themes.icon("app")), DRAWING);
        tree.png("share/icons/hicolor/256x256/apps/app.png", 256, 255);
        assert_eq!(seen(themes.icon("app")), Some((255, 64)));
        tree.png("share/icons/hicolor/128x128/apps/app.png", 128, 128);
        assert_eq!(seen(themes.icon("app")), Some((128, 64)), "the one closest above the size wanted");
        assert_eq!(seen(themes.icon("app.png")), Some((128, 64)), "a name with an extension");
        assert_eq!(themes.icon("other"), None);
    }

    #[test]
    fn the_users_theme_goes_before_hicolor_and_its_parents_in_between() {
        let tree = Tree::new();
        tree.write("share/icons/birch/index.theme", b"[Icon Theme]\nInherits=hicolor,wood\nDirectories=64/apps\n[64/apps]\nSize=64\n");
        tree.write("share/icons/wood/index.theme", b"[Icon Theme]\nInherits=birch\nDirectories=64/apps\n[64/apps]\nSize=64\n");
        for (name, theme, red) in [("a", "birch/64", 1), ("a", "wood/64", 2), ("a", "hicolor/64x64", 3), ("b", "wood/64", 2), ("b", "hicolor/64x64", 3)] {
            tree.png(&format!("share/icons/{theme}/apps/{name}.png"), 64, red);
        }
        let themes = tree.themes(&["birch", "missing", "../wood"]);
        assert_eq!(seen(themes.icon("a")), Some((1, 64)));
        assert_eq!(seen(themes.icon("b")), Some((2, 64)), "a parent before hicolor");
        assert_eq!(seen(tree.themes(&[]).icon("a")), Some((3, 64)), "no theme chosen");
        // The user's own directory extends the theme described elsewhere.
        tree.png("home/icons/birch/64/apps/a.png", 64, 9);
        assert_eq!(seen(themes.icon("a")), Some((9, 64)));
        // A sharp icon of the application is better than a small one of the theme.
        tree.write("share/icons/tiny/index.theme", b"[Icon Theme]\nDirectories=16/apps\n[16/apps]\nSize=16\n");
        tree.png("share/icons/tiny/16/apps/a.png", 16, 4);
        assert_eq!(seen(tree.themes(&["tiny"]).icon("a")), Some((3, 64)));
    }

    #[test]
    fn a_picture_outside_the_themes_is_found() {
        let tree = Tree::new();
        tree.png("share/pixmaps/old.png", 100, 7);
        tree.png("share/icons/hicolor/16x16/apps/old.png", 16, 8);
        tree.write("share/pixmaps/draw.svg", SVG);
        tree.write("share/pixmaps/very-old.xpm", b"/* XPM */");
        let themes = tree.themes(&[]);
        assert_eq!(seen(themes.icon("old")), Some((7, 64)));
        assert_eq!(seen(themes.icon("draw")), DRAWING);
        assert_eq!(themes.icon("very-old"), None);
        tree.png("share/pixmaps/small.png", 8, 5);
        tree.png("share/icons/hicolor/24x24/apps/small.png", 24, 6);
        assert_eq!(seen(themes.icon("small")), Some((6, 24)), "the larger of two small ones, wherever it is");
    }

    #[test]
    fn an_absolute_path_is_read_as_it_is() {
        let tree = Tree::new();
        let themes = tree.themes(&[]);
        let icon = |file: &Path| seen(themes.icon(file.to_str().unwrap()));
        assert_eq!(icon(&tree.png("opt/app/icon.png", 512, 3)), Some((3, 64)));
        assert_eq!(icon(&tree.png("opt/app/ICON.PNG", 32, 4)), Some((4, 32)));
        assert_eq!(icon(&tree.write("opt/app/icon.svg", SVG)), DRAWING);
        for (file, bytes) in [("icon.xpm", &b"/* XPM */"[..]), ("text.png", b"hello"), ("text.svg", b"hello"), ("icon.svgz", b"\x1f\x8b"), ("icon", SVG)] {
            assert_eq!(icon(&tree.write(&format!("opt/bad/{file}"), bytes)), None, "{file}");
        }
        assert_eq!(icon(&tree.0.path().join("opt/none.png")), None);
    }

    /// The name comes from another program's file and must not lead anywhere else.
    #[test]
    fn a_name_is_not_a_path_and_a_generic_icon_is_none() {
        let tree = Tree::new();
        tree.png("share/secret.png", 64, 1);
        tree.png("share/icons/hicolor/64x64/apps/application-x-executable.png", 64, 1);
        tree.write("share/icons/hicolor/64x64/apps/bad.png", b"\x89PNG\r\n\x1a\nbroken");
        tree.png("share/icons/hicolor/128x128/apps/bad.png", 128, 2);
        let themes = tree.themes(&[]);
        for name in ["../secret", "../../secret", "", ".", "..", "a/b", "application-x-executable"] {
            assert_eq!(themes.icon(name), None, "{name:?}");
        }
        assert_eq!(seen(themes.icon("bad")), Some((2, 64)), "a damaged picture gives way to the next");
    }

    #[test]
    fn a_chain_of_themes_ends() {
        let tree = Tree::new();
        for n in 0..MAX_THEMES * 2 {
            tree.write(&format!("share/icons/t{n}/index.theme"), format!("[Icon Theme]\nInherits=t{}\n", n + 1).as_bytes());
        }
        tree.png("share/icons/hicolor/64x64/apps/app.png", 64, 5);
        let themes = tree.themes(&["t0"]);
        assert_eq!(themes.themes.len(), MAX_THEMES + 1 + COMMON.len());
        assert_eq!(seen(themes.icon("app")), Some((5, 64)), "hicolor is looked in all the same");
    }
}
