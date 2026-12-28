//! What the dictation pill looks like (`Settings.overlay_style`, docs/dictation.md §39.6): its
//! layout, its waveform, the waveform's colour, its background, its size and how much of the
//! recognised text it shows. The webview draws it; the core checks and keeps it.

use serde::{Deserialize, Deserializer, Serialize, Serializer};

/// How the pill is laid out.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OverlayLayout {
    /// The capsule with the waveform, and the text in a box of its own next to it.
    #[default]
    Split,
    /// The waveform and the text in one panel.
    Panel,
    /// The capsule alone, without the recognised text.
    Minimal,
}

/// How the pill draws the voice: a waveform by its id (`packages/ui/src/wave/styles.ts`).
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OverlayWave {
    /// Round bars in the mode's colour.
    Mode,
    /// Blue to purple to teal across the bars, in its own colours.
    Aurora,
    /// The colour warms as the voice gets louder.
    #[default]
    Heat,
    /// A taller, paler layer behind the bars that falls more slowly.
    Echo,
    /// Thin bars, close together.
    Fine,
    /// Seven wide bars, in their own colours.
    Bold,
    /// Bars whose light grows with the voice.
    Glow,
    /// Dots that grow into bars.
    Dots,
    /// The voice comes in at the right and moves to the left.
    Flow,
    /// Orange in the middle, rose and purple at the ends: its own colours.
    Sunset,
    /// Green to cyan with a reflection, in its own colours.
    Mint,
    /// Blue and green glass by turns with gold ends, in its own colours.
    Liuli,
    /// Violet bars with a band of gold winding through them: its own colours.
    Plumgold,
    /// Thin bars from green over blue to rose that light up from the middle, in their own colours.
    Prism,
}

/// The colour of the waveform, the mode's icon and the capsule's edge.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub enum OverlayColor {
    /// The mode's own: dictation blue, translation purple, a question green.
    #[default]
    Mode,
    /// Blue.
    Blue,
    /// Purple.
    Purple,
    /// Green.
    Green,
    /// Pink.
    Pink,
    /// A colour of the user's own: red, green and blue (`#rrggbb`).
    Custom([u8; 3]),
}

impl OverlayColor {
    /// A colour by its wire name, or `#rrggbb` in either case.
    pub fn parse(text: &str) -> Option<Self> {
        Some(match text {
            "mode" => Self::Mode,
            "blue" => Self::Blue,
            "purple" => Self::Purple,
            "green" => Self::Green,
            "pink" => Self::Pink,
            _ => {
                let hex = text.strip_prefix('#').filter(|hex| hex.len() == 6 && hex.bytes().all(|b| b.is_ascii_hexdigit()))?;
                let [_, r, g, b] = u32::from_str_radix(hex, 16).ok()?.to_be_bytes();
                Self::Custom([r, g, b])
            }
        })
    }
}

impl std::fmt::Display for OverlayColor {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Mode => f.write_str("mode"),
            Self::Blue => f.write_str("blue"),
            Self::Purple => f.write_str("purple"),
            Self::Green => f.write_str("green"),
            Self::Pink => f.write_str("pink"),
            Self::Custom([r, g, b]) => write!(f, "#{r:02x}{g:02x}{b:02x}"),
        }
    }
}

impl Serialize for OverlayColor {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(self)
    }
}

impl<'de> Deserialize<'de> for OverlayColor {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let text = String::deserialize(deserializer)?;
        Self::parse(&text).ok_or_else(|| serde::de::Error::custom("overlay_style.color: 不是可用的颜色（预设名称或 #rrggbb）"))
    }
}

/// The pill's background.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OverlaySurface {
    /// As the theme is.
    #[default]
    Auto,
    /// Dark.
    Dark,
    /// Light.
    Light,
    /// Nearly black, whatever the theme is.
    Ink,
}

/// The pill's size.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OverlaySize {
    /// Small.
    Small,
    /// Medium.
    #[default]
    Medium,
    /// Large.
    Large,
}

/// How much of the recognised text the pill shows; [`OverlayLayout::Minimal`] shows none.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OverlayText {
    /// Up to four lines.
    #[default]
    Full,
    /// One line.
    Line,
    /// None.
    Off,
}

/// `Settings.overlay_style`.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct OverlayStyle {
    /// Its layout.
    pub layout: OverlayLayout,
    /// Its waveform.
    pub wave: OverlayWave,
    /// The waveform's colour.
    pub color: OverlayColor,
    /// Its background.
    pub surface: OverlaySurface,
    /// Its size.
    pub size: OverlaySize,
    /// How much of the recognised text it shows.
    pub text: OverlayText,
}

impl OverlayStyle {
    /// Nothing differs from the default: a settings file does not hold it.
    pub fn is_default(&self) -> bool {
        *self == Self::default()
    }

    /// Read a saved style leniently, field by field: a value this build does not know (a newer
    /// build's, an edited file) is that field's default.
    fn from_value(value: &serde_json::Value) -> Self {
        fn field<T: Default + serde::de::DeserializeOwned>(value: &serde_json::Value, key: &str) -> T {
            value.get(key).and_then(|v| serde_json::from_value(v.clone()).ok()).unwrap_or_default()
        }
        Self {
            layout: field(value, "layout"),
            wave: field(value, "wave"),
            color: field(value, "color"),
            surface: field(value, "surface"),
            size: field(value, "size"),
            text: field(value, "text"),
        }
    }
}

/// `Settings.overlay_style` from a settings file: never a reason to set the whole file aside.
pub(crate) fn lenient<'de, D: Deserializer<'de>>(deserializer: D) -> Result<OverlayStyle, D::Error> {
    Ok(OverlayStyle::from_value(&serde_json::Value::deserialize(deserializer)?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_style_has_its_wire_names_and_a_colour_of_ones_own() {
        let style = OverlayStyle::default();
        assert_eq!(serde_json::to_string(&style).unwrap(), r#"{"layout":"split","wave":"heat","color":"mode","surface":"auto","size":"medium","text":"full"}"#);
        assert!(style.is_default());
        let own = OverlayStyle {
            layout: OverlayLayout::Minimal,
            wave: OverlayWave::Dots,
            color: OverlayColor::parse("#0A84FF").unwrap(),
            surface: OverlaySurface::Dark,
            size: OverlaySize::Large,
            text: OverlayText::Off,
        };
        let json = serde_json::to_string(&own).unwrap();
        assert_eq!(json, r##"{"layout":"minimal","wave":"dots","color":"#0a84ff","surface":"dark","size":"large","text":"off"}"##);
        assert_eq!(serde_json::from_str::<OverlayStyle>(&json).unwrap(), own);
        for name in ["mode", "blue", "purple", "green", "pink"] {
            assert_eq!(OverlayColor::parse(name).unwrap().to_string(), name);
        }
        for wave in ["mode", "aurora", "heat", "echo", "fine", "bold", "glow", "dots", "flow", "sunset", "mint", "liuli", "plumgold", "prism"] {
            let read: OverlayWave = serde_json::from_value(wave.into()).unwrap();
            assert_eq!(serde_json::to_value(read).unwrap(), wave);
        }
        for surface in ["auto", "dark", "light", "ink"] {
            let read: OverlaySurface = serde_json::from_value(surface.into()).unwrap();
            assert_eq!(serde_json::to_value(read).unwrap(), surface);
        }
        for bad in ["", "red", "orange", "theme", "#fff", "#12345g", "0a84ff", "#0a84ff0"] {
            assert_eq!(OverlayColor::parse(bad), None, "{bad}");
        }
    }

    /// A command with a value the core does not know is refused; the settings file's reader takes
    /// the field's default and keeps the others.
    #[test]
    fn a_command_is_strict_and_a_file_is_read_field_by_field() {
        assert!(serde_json::from_str::<OverlayStyle>(r#"{"color":"plaid"}"#).is_err());
        assert!(serde_json::from_str::<OverlayStyle>(r#"{"layout":"round"}"#).is_err());
        let read = |json: &str| OverlayStyle::from_value(&serde_json::from_str(json).unwrap());
        assert_eq!(
            read(r#"{"layout":"round","wave":"dots","color":"plaid","surface":7,"size":"small","text":null,"later":true}"#),
            OverlayStyle { wave: OverlayWave::Dots, size: OverlaySize::Small, ..OverlayStyle::default() }
        );
        // A waveform of a newer build is the default one, and nothing else of the look changes.
        assert_eq!(
            read(r##"{"layout":"panel","wave":"a_later_one","color":"#0a84ff","size":"large"}"##),
            OverlayStyle { layout: OverlayLayout::Panel, color: OverlayColor::Custom([0x0a, 0x84, 0xff]), size: OverlaySize::Large, ..OverlayStyle::default() }
        );
        // So is a background: the pill is as the theme is again.
        assert_eq!(
            read(r##"{"wave":"prism","color":"#0a84ff","surface":"a_later_one","size":"large"}"##),
            OverlayStyle { wave: OverlayWave::Prism, color: OverlayColor::Custom([0x0a, 0x84, 0xff]), size: OverlaySize::Large, ..OverlayStyle::default() }
        );
        for other in ["null", "[]", r#""panel""#, "3"] {
            assert_eq!(read(other), OverlayStyle::default(), "{other}");
        }
    }
}
