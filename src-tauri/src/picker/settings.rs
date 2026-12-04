//! Paste picker preferences: keys, defaults, validation and an in-memory cache.
//!
//! The values live in the key-value settings table like every other preference.
//! They are loaded once at startup and refreshed on every accepted write, so the
//! hotkey path never waits on the database.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use serde::Serialize;

/// Shortcut that opens the picker.
pub const HOTKEY_KEY: &str = "paste_picker_hotkey";
/// Where on the chosen screen the picker appears.
pub const POSITION_KEY: &str = "paste_picker_position";
/// How many clips the picker shows.
pub const COUNT_KEY: &str = "paste_picker_count";
/// Whether pinned clips may appear in the picker.
pub const INCLUDE_PINNED_KEY: &str = "paste_picker_include_pinned";
/// Whether clips received from other devices may appear in the picker.
pub const INCLUDE_RECEIVED_KEY: &str = "paste_picker_include_received";
/// Visual style of the picker, used by the final design.
pub const STYLE_KEY: &str = "paste_picker_style";
/// Whether choosing a clip also sends the paste keystroke.
pub const AUTO_PASTE_KEY: &str = "paste_picker_auto_paste";

/// What Enter does with the selected clip in the panel: copy or paste.
pub const PANEL_ENTER_ACTION_KEY: &str = "panel_enter_action";

/// Default picker shortcut, spelled like the stored panel hotkey.
pub const DEFAULT_HOTKEY: &str = "Ctrl+Alt+V";

/// Where the picker sits on its screen.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PickerPosition {
    /// Centred horizontally near the bottom of the usable area.
    #[default]
    BottomCenter,
    /// Centred horizontally near the top of the usable area.
    TopCenter,
    /// Next to the mouse cursor, kept fully on screen.
    NearCursor,
}

impl PickerPosition {
    /// Parse a stored value; None for anything unknown.
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "bottom_center" => Some(Self::BottomCenter),
            "top_center" => Some(Self::TopCenter),
            "near_cursor" => Some(Self::NearCursor),
            _ => None,
        }
    }
}

/// The picker's visual style.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PickerStyle {
    /// A row of cards.
    #[default]
    Horizontal,
    /// A column of rows.
    Vertical,
    /// A grid of cards.
    Grid,
}

impl PickerStyle {
    /// Parse a stored value; None for anything unknown.
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "horizontal" => Some(Self::Horizontal),
            "vertical" => Some(Self::Vertical),
            "grid" => Some(Self::Grid),
            _ => None,
        }
    }
}

/// Clip counts the picker accepts.
pub const ALLOWED_COUNTS: [usize; 3] = [3, 6, 9];
/// Clip count used when nothing valid is stored.
pub const DEFAULT_COUNT: usize = 6;

/// Every paste picker preference, with defaults filled in.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PickerSettings {
    /// Shortcut that opens the picker.
    pub hotkey: String,
    /// Where the picker appears on its screen.
    pub position: PickerPosition,
    /// Number of clips shown.
    pub count: usize,
    /// Whether pinned clips may appear.
    pub include_pinned: bool,
    /// Whether received clips may appear.
    pub include_received: bool,
    /// Visual style.
    pub style: PickerStyle,
    /// Whether choosing also pastes.
    pub auto_paste: bool,
}

impl Default for PickerSettings {
    fn default() -> Self {
        Self {
            hotkey: DEFAULT_HOTKEY.to_string(),
            position: PickerPosition::default(),
            count: DEFAULT_COUNT,
            include_pinned: false,
            include_received: false,
            style: PickerStyle::default(),
            auto_paste: true,
        }
    }
}

fn parse_bool(value: &str) -> Option<bool> {
    match value {
        "true" => Some(true),
        "false" => Some(false),
        _ => None,
    }
}

fn parse_count(value: &str) -> Option<usize> {
    value.parse::<usize>().ok().filter(|n| ALLOWED_COUNTS.contains(n))
}

impl PickerSettings {
    /// Build from the stored settings. A missing or unreadable value keeps its
    /// default, so a bad row never stops the app.
    pub fn from_map(map: &HashMap<String, String>) -> Self {
        let mut settings = Self::default();
        for (key, value) in map {
            settings.apply(key, value);
        }
        settings
    }

    /// Apply one stored value if it is a valid picker setting. Returns whether
    /// anything changed.
    pub fn apply(&mut self, key: &str, value: &str) -> bool {
        let before = self.clone();
        match key {
            HOTKEY_KEY if !value.trim().is_empty() => self.hotkey = value.trim().to_string(),
            POSITION_KEY => {
                if let Some(v) = PickerPosition::parse(value) {
                    self.position = v;
                }
            }
            COUNT_KEY => {
                if let Some(v) = parse_count(value) {
                    self.count = v;
                }
            }
            INCLUDE_PINNED_KEY => {
                if let Some(v) = parse_bool(value) {
                    self.include_pinned = v;
                }
            }
            INCLUDE_RECEIVED_KEY => {
                if let Some(v) = parse_bool(value) {
                    self.include_received = v;
                }
            }
            STYLE_KEY => {
                if let Some(v) = PickerStyle::parse(value) {
                    self.style = v;
                }
            }
            AUTO_PASTE_KEY => {
                if let Some(v) = parse_bool(value) {
                    self.auto_paste = v;
                }
            }
            _ => {}
        }
        *self != before
    }
}

/// Whether `key` belongs to the paste picker.
pub fn is_picker_key(key: &str) -> bool {
    matches!(
        key,
        HOTKEY_KEY
            | POSITION_KEY
            | COUNT_KEY
            | INCLUDE_PINNED_KEY
            | INCLUDE_RECEIVED_KEY
            | STYLE_KEY
            | AUTO_PASTE_KEY
    )
}

/// Check a value written through the generic `set_setting` command. The hotkey
/// is refused here because it must go through `set_paste_picker_hotkey`, which
/// registers it before saving.
pub fn validate_generic(key: &str, value: &str) -> Result<(), String> {
    let ok = match key {
        HOTKEY_KEY => {
            return Err("Change the paste picker shortcut with set_paste_picker_hotkey".into())
        }
        POSITION_KEY => PickerPosition::parse(value).is_some(),
        COUNT_KEY => parse_count(value).is_some(),
        INCLUDE_PINNED_KEY | INCLUDE_RECEIVED_KEY | AUTO_PASTE_KEY => parse_bool(value).is_some(),
        STYLE_KEY => PickerStyle::parse(value).is_some(),
        PANEL_ENTER_ACTION_KEY => matches!(value, "copy" | "paste"),
        _ => return Ok(()),
    };
    if ok {
        Ok(())
    } else {
        let allowed = match key {
            POSITION_KEY => "bottom_center, top_center or near_cursor",
            COUNT_KEY => "3, 6 or 9",
            STYLE_KEY => "horizontal, vertical or grid",
            PANEL_ENTER_ACTION_KEY => "copy or paste",
            _ => "true or false",
        };
        Err(format!("{key} must be {allowed}, not {value:?}"))
    }
}

fn cache() -> &'static Mutex<PickerSettings> {
    static CACHE: OnceLock<Mutex<PickerSettings>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(PickerSettings::default()))
}

/// The settings currently in effect.
pub fn cached() -> PickerSettings {
    cache().lock().unwrap_or_else(|p| p.into_inner()).clone()
}

/// Replace the cached settings, used once at startup.
pub fn set_cached(settings: PickerSettings) {
    *cache().lock().unwrap_or_else(|p| p.into_inner()) = settings;
}

/// Update one cached value after it was saved.
pub fn update_cached(key: &str, value: &str) {
    cache().lock().unwrap_or_else(|p| p.into_inner()).apply(key, value);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_match_the_confirmed_design() {
        let d = PickerSettings::default();
        assert_eq!(d.hotkey, "Ctrl+Alt+V");
        assert_eq!(d.position, PickerPosition::BottomCenter);
        assert_eq!(d.count, 6);
        assert!(!d.include_pinned);
        assert!(!d.include_received);
        assert_eq!(d.style, PickerStyle::Horizontal);
        assert!(d.auto_paste);
    }

    #[test]
    fn from_map_reads_valid_values_and_ignores_bad_ones() {
        let map: HashMap<String, String> = [
            (POSITION_KEY, "near_cursor"),
            (COUNT_KEY, "4"),
            (INCLUDE_PINNED_KEY, "true"),
            (INCLUDE_RECEIVED_KEY, "yes"),
            (STYLE_KEY, "grid"),
            (AUTO_PASTE_KEY, "false"),
            (HOTKEY_KEY, " Ctrl+Shift+B "),
            ("hotkey", "Super+V"),
        ]
        .into_iter()
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect();
        let s = PickerSettings::from_map(&map);
        assert_eq!(s.position, PickerPosition::NearCursor);
        assert_eq!(s.count, 6, "4 is not allowed, the default stays");
        assert!(s.include_pinned);
        assert!(!s.include_received, "yes is not a bool value");
        assert_eq!(s.style, PickerStyle::Grid);
        assert!(!s.auto_paste);
        assert_eq!(s.hotkey, "Ctrl+Shift+B");
    }

    #[test]
    fn empty_stored_hotkey_keeps_the_default() {
        let mut s = PickerSettings::default();
        assert!(!s.apply(HOTKEY_KEY, "   "));
        assert_eq!(s.hotkey, DEFAULT_HOTKEY);
    }

    #[test]
    fn generic_validation_accepts_every_allowed_value() {
        for (key, value) in [
            (POSITION_KEY, "bottom_center"),
            (POSITION_KEY, "top_center"),
            (POSITION_KEY, "near_cursor"),
            (COUNT_KEY, "3"),
            (COUNT_KEY, "6"),
            (COUNT_KEY, "9"),
            (INCLUDE_PINNED_KEY, "true"),
            (INCLUDE_RECEIVED_KEY, "false"),
            (STYLE_KEY, "horizontal"),
            (STYLE_KEY, "vertical"),
            (STYLE_KEY, "grid"),
            (AUTO_PASTE_KEY, "true"),
            (PANEL_ENTER_ACTION_KEY, "copy"),
            (PANEL_ENTER_ACTION_KEY, "paste"),
            ("theme", "anything"),
        ] {
            assert!(validate_generic(key, value).is_ok(), "{key}={value}");
        }
    }

    #[test]
    fn generic_validation_rejects_unknown_values_plainly() {
        for (key, value) in [
            (POSITION_KEY, "center"),
            (POSITION_KEY, "Bottom_Center"),
            (COUNT_KEY, "0"),
            (COUNT_KEY, "5"),
            (COUNT_KEY, "10"),
            (COUNT_KEY, "18446744073709551616"),
            (COUNT_KEY, "-6"),
            (COUNT_KEY, " 6"),
            (COUNT_KEY, "five"),
            (INCLUDE_PINNED_KEY, "1"),
            (STYLE_KEY, "list"),
            (AUTO_PASTE_KEY, ""),
            (PANEL_ENTER_ACTION_KEY, "Paste"),
            (PANEL_ENTER_ACTION_KEY, ""),
        ] {
            let err = validate_generic(key, value).err().unwrap_or_default();
            assert!(err.starts_with(key), "{key}={value}: {err}");
        }
        assert!(validate_generic(HOTKEY_KEY, "Ctrl+Alt+V").is_err());
    }

    #[test]
    fn picker_keys_are_recognised() {
        assert!(is_picker_key(COUNT_KEY));
        assert!(is_picker_key(HOTKEY_KEY));
        assert!(!is_picker_key("hotkey"));
        assert!(!is_picker_key("window_screen"));
    }

    #[test]
    fn counts_from_earlier_builds_fall_back_to_six() {
        for stored in ["5", "0", "4", "12", "99999999999999999999", "abc", ""] {
            let map: HashMap<String, String> =
                [(COUNT_KEY.to_string(), stored.to_string())].into_iter().collect();
            assert_eq!(PickerSettings::from_map(&map).count, 6, "stored {stored:?}");
        }
        for allowed in ALLOWED_COUNTS {
            let map: HashMap<String, String> =
                [(COUNT_KEY.to_string(), allowed.to_string())].into_iter().collect();
            assert_eq!(PickerSettings::from_map(&map).count, allowed);
        }
    }

    #[test]
    fn refused_count_names_the_allowed_values() {
        let err = validate_generic(COUNT_KEY, "5").err().unwrap_or_default();
        assert!(err.contains("3, 6 or 9"), "{err}");
    }

    #[test]
    fn apply_reports_changes() {
        let mut s = PickerSettings::default();
        assert!(s.apply(COUNT_KEY, "3"));
        assert!(!s.apply(COUNT_KEY, "3"));
        assert!(!s.apply("unrelated", "x"));
    }
}
