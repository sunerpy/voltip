//! Home Assistant's names and the home term pack made of them (docs/dictation.md §36): the names of
//! the user's areas, devices and entities, in front of the personal dictionary in a home take's
//! glossary, so the recogniser hears 「猪灯」 where it would write 「朱灯」. Only the recognisers that
//! take a glossary use them (a cloud service's prompt or hot words); the local models do not.

use crate::vocabulary::{GLOSSARY_SEPARATOR, MAX_GLOSSARY_CHARS, MAX_GLOSSARY_TERMS, MAX_TERM_CHARS};

/// The entity domains whose names from the integration (`original_name`) join the term pack: the
/// things a spoken command switches, moves, sets or runs. Every other entity (a sensor, a button, an
/// update) joins only by a name the user gave it, or by an alias.
pub const PRIMARY_DOMAINS: [&str; 13] =
    ["light", "switch", "fan", "cover", "climate", "humidifier", "media_player", "lock", "vacuum", "valve", "water_heater", "scene", "script"];

/// An area (`config/area_registry/list`).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct HomeArea {
    /// Its name.
    pub name: String,
    /// The other names it answers to by voice (`aliases`).
    pub aliases: Vec<String>,
}

/// A device (`config/device_registry/list`).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct HomeDevice {
    /// The integration's name for it (`name`).
    pub name: Option<String>,
    /// The name the user gave it (`name_by_user`).
    pub name_by_user: Option<String>,
    /// It is disabled (`disabled_by` is set).
    pub disabled: bool,
}

/// An entity (`config/entity_registry/list`).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct HomeEntity {
    /// Its domain: the part of its `entity_id` before the dot (`light`).
    pub domain: String,
    /// The name the user gave it (`name`).
    pub name: Option<String>,
    /// The integration's name for it (`original_name`).
    pub original_name: Option<String>,
    /// The other names it answers to by voice (`aliases`).
    pub aliases: Vec<String>,
    /// `config` or `diagnostic` for an entity that is not what its device is for
    /// (`entity_category`); `None` for one that is.
    pub entity_category: Option<String>,
    /// It is disabled (`disabled_by` is set).
    pub disabled: bool,
    /// It is hidden (`hidden_by` is set).
    pub hidden: bool,
}

impl HomeEntity {
    /// What its device is for and in use: a [`PRIMARY_DOMAINS`] domain, no `entity_category`,
    /// neither disabled nor hidden. Only such an entity's integration-given name joins the term pack.
    pub fn is_primary(&self) -> bool {
        PRIMARY_DOMAINS.contains(&self.domain.as_str())
            && self.entity_category.as_deref().is_none_or(|category| category.trim().is_empty())
            && !self.disabled
            && !self.hidden
    }
}

/// The areas, devices and entities Home Assistant's registries list, as [`term_pack`] reads them.
/// `Debug` shows the counts: the names are the user's.
#[derive(Clone, Default, PartialEq, Eq)]
pub struct HomeNames {
    /// The areas.
    pub areas: Vec<HomeArea>,
    /// The devices.
    pub devices: Vec<HomeDevice>,
    /// The entities.
    pub entities: Vec<HomeEntity>,
}

impl std::fmt::Debug for HomeNames {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("HomeNames").field("areas", &self.areas.len()).field("devices", &self.devices.len()).field("entities", &self.entities.len()).finish()
    }
}

/// The home term pack (docs/dictation.md §36): the names a spoken command may use, in the order
/// they count —
/// 1. every entity's aliases;
/// 2. each area's name and its aliases;
/// 3. the names the user gave devices (`name_by_user`);
/// 4. the names the user gave entities (`name`);
/// 5. the devices' own names (`name`);
/// 6. the integration-given names (`original_name`) of the primary entities
///    ([`HomeEntity::is_primary`]).
///
/// Steps 3 to 6 skip disabled devices and entities. Each name is trimmed and taken when it is 1 to
/// [`MAX_TERM_CHARS`] characters without a control character and not in the pack already (ignoring
/// ASCII case). The pack fits one glossary — [`MAX_GLOSSARY_TERMS`] terms, [`MAX_GLOSSARY_CHARS`]
/// characters with the separators — and a name that would not fit is skipped: a later, shorter one
/// may still. The names are Home Assistant's, untrusted: they go into the recogniser's prompt only.
pub fn term_pack(names: &HomeNames) -> Vec<String> {
    let devices = || names.devices.iter().filter(|device| !device.disabled);
    let entities = || names.entities.iter().filter(|entity| !entity.disabled);
    let candidates = names
        .entities
        .iter()
        .flat_map(|entity| entity.aliases.iter())
        .chain(names.areas.iter().flat_map(|area| std::iter::once(&area.name).chain(area.aliases.iter())))
        .chain(devices().filter_map(|device| device.name_by_user.as_ref()))
        .chain(entities().filter_map(|entity| entity.name.as_ref()))
        .chain(devices().filter_map(|device| device.name.as_ref()))
        .chain(entities().filter(|entity| entity.is_primary()).filter_map(|entity| entity.original_name.as_ref()));
    let mut pack: Vec<String> = Vec::new();
    let mut chars = 0;
    for name in candidates {
        if pack.len() == MAX_GLOSSARY_TERMS {
            break;
        }
        let term = name.trim();
        let count = term.chars().count();
        if count == 0 || count > MAX_TERM_CHARS || term.chars().any(char::is_control) || pack.iter().any(|t| t.eq_ignore_ascii_case(term)) {
            continue;
        }
        let cost = count + if pack.is_empty() { 0 } else { GLOSSARY_SEPARATOR.chars().count() };
        if chars + cost > MAX_GLOSSARY_CHARS {
            continue;
        }
        chars += cost;
        pack.push(term.to_owned());
    }
    pack
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vocabulary::glossary_prompt;

    fn area(name: &str, aliases: &[&str]) -> HomeArea {
        HomeArea { name: name.into(), aliases: aliases.iter().map(|a| (*a).to_owned()).collect() }
    }

    fn device(name: Option<&str>, by_user: Option<&str>) -> HomeDevice {
        HomeDevice { name: name.map(str::to_owned), name_by_user: by_user.map(str::to_owned), disabled: false }
    }

    fn entity(domain: &str, name: Option<&str>, original: Option<&str>, aliases: &[&str]) -> HomeEntity {
        HomeEntity {
            domain: domain.into(),
            name: name.map(str::to_owned),
            original_name: original.map(str::to_owned),
            aliases: aliases.iter().map(|a| (*a).to_owned()).collect(),
            ..HomeEntity::default()
        }
    }

    /// A home as Home Assistant lists it (docs/dictation.md §36): every kind of name joins the
    /// pack, in the order of the six steps — an entity's own `name` and its `original_name` both.
    #[test]
    fn every_kind_of_name_joins_the_pack_in_order() {
        let names = HomeNames {
            areas: vec![area("客厅", &["起居室"]), area("书房", &[])],
            devices: vec![device(Some("Yeelight Ceiling 22"), Some("吸顶灯")), device(Some("小米空调"), None)],
            entities: vec![
                entity("light", None, Some("Ceiling Light"), &["猪灯"]),
                entity("switch", Some("鱼缸开关"), Some("Plug Switch"), &[]),
                entity("climate", None, Some("空调"), &["冷气"]),
                entity("sensor", None, Some("Temperature"), &[]),
                entity("sensor", Some("客厅温度"), Some("Humidity"), &[]),
            ],
        };
        assert_eq!(
            term_pack(&names),
            [
                // 1. aliases, 2. areas, 3. the devices' names by the user, 4. the entities' names by
                // the user, 5. the devices' own names, 6. the primary entities' original names.
                "猪灯",
                "冷气",
                "客厅",
                "起居室",
                "书房",
                "吸顶灯",
                "鱼缸开关",
                "客厅温度",
                "Yeelight Ceiling 22",
                "小米空调",
                "Ceiling Light",
                "Plug Switch",
                "空调",
            ],
            "a sensor joins only by the name the user gave it"
        );
        assert_eq!(format!("{names:?}"), "HomeNames { areas: 2, devices: 2, entities: 5 }", "Debug shows counts, not the user's names");
        assert!(term_pack(&HomeNames::default()).is_empty());
    }

    /// Only a primary entity's integration-given name joins: a primary domain, no entity category,
    /// neither disabled nor hidden. Steps 3 to 6 skip what is disabled; the aliases of step 1 are
    /// the user's names for voice and join whatever the entity's state.
    #[test]
    fn disabled_hidden_and_secondary_entities_and_devices_stay_out() {
        let diagnostic = HomeEntity { entity_category: Some("diagnostic".into()), ..entity("switch", None, Some("Restart"), &[]) };
        let config = HomeEntity { entity_category: Some("config".into()), ..entity("light", None, Some("Night Mode"), &[]) };
        let blank_category = HomeEntity { entity_category: Some(" ".into()), ..entity("fan", None, Some("Fan"), &[]) };
        let hidden = HomeEntity { hidden: true, ..entity("light", Some("Hidden Lamp"), Some("Hidden Original"), &[]) };
        let disabled = HomeEntity { disabled: true, ..entity("light", Some("Old Lamp"), Some("Old Original"), &["老台灯"]) };
        let off_device = HomeDevice { disabled: true, ..device(Some("Old Hub"), Some("旧网关")) };
        let names = HomeNames {
            areas: Vec::new(),
            devices: vec![off_device, device(Some("Hub"), None)],
            entities: vec![
                diagnostic.clone(),
                config.clone(),
                blank_category.clone(),
                hidden.clone(),
                disabled.clone(),
                entity("button", None, Some("Press"), &[]),
            ],
        };
        assert_eq!(term_pack(&names), ["老台灯", "Hidden Lamp", "Hub", "Fan"]);
        assert!(!diagnostic.is_primary() && !config.is_primary() && !hidden.is_primary() && !disabled.is_primary());
        assert!(blank_category.is_primary(), "a blank category is none");
        for domain in PRIMARY_DOMAINS {
            assert!(entity(domain, None, None, &[]).is_primary(), "{domain}");
        }
        assert!(!entity("sensor", None, None, &[]).is_primary() && !entity("LIGHT", None, None, &[]).is_primary(), "domains are lower case");
    }

    /// Each name is trimmed and must be 1 to 64 characters without a control character; one already
    /// in (ignoring ASCII case) is skipped, the first spelling kept.
    #[test]
    fn names_are_trimmed_checked_and_deduplicated() {
        let longest = "灯".repeat(MAX_TERM_CHARS);
        let names = HomeNames {
            areas: vec![area("  客厅  ", &["", "   ", "客厅"]), area("Kitchen", &["kitchen", "KITCHEN"])],
            devices: vec![device(Some("TV"), Some("tv")), device(Some(&"长".repeat(MAX_TERM_CHARS + 1)), Some(&longest))],
            entities: vec![entity("light", Some("床头\n灯"), Some("Lamp\tA"), &["Ä", "ä"])],
        };
        assert_eq!(term_pack(&names), ["Ä", "ä", "客厅", "Kitchen", "tv", longest.as_str()], "non-ASCII letters keep their case");
    }

    /// The pack fits one glossary: at most 200 terms, and 1000 characters with the separators; a
    /// name that would pass the characters is skipped and a shorter one after it still joins.
    #[test]
    fn the_pack_fits_one_glossary_and_skips_what_does_not_fit() {
        let numbered: Vec<String> = (0..250).map(|i| format!("{i:03}")).collect();
        let aliases: Vec<&str> = numbered.iter().map(String::as_str).collect();
        let many = HomeNames { entities: vec![entity("light", None, None, &aliases)], ..HomeNames::default() };
        let pack = term_pack(&many);
        assert_eq!(pack.len(), MAX_GLOSSARY_TERMS, "3 + 199 × 5 = 998 characters: the term cap binds");
        assert_eq!(pack.last().map(String::as_str), Some("199"));
        let long: Vec<String> = (0..16).map(|i| format!("{i:02}{}", "x".repeat(60))).collect();
        let mut aliases: Vec<&str> = long.iter().map(String::as_str).collect();
        aliases.push("Go");
        let wide = HomeNames { areas: vec![area("书房", &aliases)], ..HomeNames::default() };
        let pack = term_pack(&wide);
        // 书房 + 15 × 62 + 15 × 2 = 962; the 16th long name would make it 1026, 「Go」 makes it 966.
        assert_eq!(pack.len(), 17, "{pack:?}");
        assert_eq!(pack[15], long[14]);
        assert_eq!(pack.last().map(String::as_str), Some("Go"), "skipped, not stopped");
        assert!(!pack.contains(&long[15]));
        let prompt = glossary_prompt(&pack).unwrap();
        assert!(prompt.chars().count() <= MAX_GLOSSARY_CHARS, "{}", prompt.chars().count());
    }
}
