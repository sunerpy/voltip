//! What the dictation pill looks like (`Settings.overlay_style`, docs/dictation.md §39.6): its
//! layout, its waveform, the waveform's colour, its background, its size and how much of the
//! recognised text it shows. The webview draws it; the core checks and keeps it.

use serde::{Deserialize, Deserializer, Serialize, Serializer};

/// How the pill is laid out.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OverlayLayout {
    /// One panel that grows with what it shows.
    #[default]
    Panel,
    /// A small bar with the waveform alone; the buttons come when the pointer is on it.
    Minimal,
    /// The pill with everything on it.
    Detailed,
}

/// How the pill draws the voice.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OverlayWave {
    /// The wave leaves a text cursor and flows away from it.
    #[default]
    Cursor,
    /// Bars.
    Bars,
    /// Dots.
    Dots,
    /// One line.
    Line,
}

/// The colour of the waveform, the cursor, the mode's icon and the progress.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub enum OverlayColor {
    /// The theme's accent colour.
    #[default]
    Theme,
    /// The text's colour.
    Mono,
    /// Blue.
    Blue,
    /// Green.
    Green,
    /// Orange.
    Orange,
    /// Pink.
    Pink,
    /// A colour of the user's own: red, green and blue (`#rrggbb`).
    Custom([u8; 3]),
}

impl OverlayColor {
    /// A colour by its wire name, or `#rrggbb` in either case.
    pub fn parse(text: &str) -> Option<Self> {
        Some(match text {
            "theme" => Self::Theme,
            "mono" => Self::Mono,
            "blue" => Self::Blue,
            "green" => Self::Green,
            "orange" => Self::Orange,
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
            Self::Theme => f.write_str("theme"),
            Self::Mono => f.write_str("mono"),
            Self::Blue => f.write_str("blue"),
            Self::Green => f.write_str("green"),
            Self::Orange => f.write_str("orange"),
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

/// How much of the recognised text the pill shows.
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
        assert_eq!(
            serde_json::to_string(&style).unwrap(),
            r#"{"layout":"panel","wave":"cursor","color":"theme","surface":"auto","size":"medium","text":"full"}"#
        );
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
        for name in ["theme", "mono", "blue", "green", "orange", "pink"] {
            assert_eq!(OverlayColor::parse(name).unwrap().to_string(), name);
        }
        for bad in ["", "red", "#fff", "#12345g", "0a84ff", "#0a84ff0"] {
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
            read(r#"{"layout":"round","wave":"line","color":"plaid","surface":7,"size":"small","text":null,"later":true}"#),
            OverlayStyle { wave: OverlayWave::Line, size: OverlaySize::Small, ..OverlayStyle::default() }
        );
        for other in ["null", "[]", r#""panel""#, "3"] {
            assert_eq!(read(other), OverlayStyle::default(), "{other}");
        }
    }
}
