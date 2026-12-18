//! Opening the panel on the screen the user is working on.
//!
//! The placement math lives in `synapt_core::placement`; this module is the glue
//! to Tauri and mirrors Synapt's `window_placement`. [`position_before_show`] is
//! the single entry point for the panel: every path that shows it (hotkey, tray,
//! setup flow) calls it immediately before `show()`, so the panel is already on
//! the right monitor when it appears and never flashes on the wrong one. The
//! paste picker can reuse it for its own window. SynaptClip never anchors the
//! panel to the tray icon, so the same rule applies to the tray path.
//!
//! When the `window_screen` setting is `primary`, placement is unsupported
//! (Wayland) or any lookup fails, the window is centred on its current monitor
//! with `center()`, exactly as before this module existed.
//!
//! Coordinate spaces. The core functions need one consistent global space for
//! the cursor and every monitor. On Windows, tao reports true physical desktop
//! pixels for all of them and positions windows in physical pixels, so values
//! pass through unchanged. On macOS (and X11), tao derives each monitor's
//! "physical" rectangle by multiplying its logical rectangle by that monitor's
//! own scale factor, and the cursor by the primary monitor's scale, so raw
//! physical values from two monitors with different scales do not share a
//! space. There the boundary divides every value back to logical points, which
//! is the space the OS positions windows in, runs the same core math with a
//! scale factor of 1.0, and sets a logical position.

use std::sync::atomic::{AtomicU8, Ordering};

use synapt_core::placement::{self, LogicalSize, MonitorInfo, Point, Rect, ScreenMode};

/// Settings key that chooses the screen the overlay opens on.
pub const WINDOW_SCREEN_KEY: &str = "window_screen";

/// The cached mode, so the show path never waits on the database.
static SCREEN_MODE: AtomicU8 = AtomicU8::new(0);

/// Parse a stored `window_screen` value. Anything but "primary" means cursor.
pub fn parse_screen_mode(value: Option<&str>) -> ScreenMode {
    match value.map(str::trim) {
        Some(v) if v.eq_ignore_ascii_case("primary") => ScreenMode::Primary,
        _ => ScreenMode::Cursor,
    }
}

/// Whether a value is one the `window_screen` setting accepts.
pub fn is_valid_screen_value(value: &str) -> bool {
    matches!(value, "cursor" | "primary")
}

/// Remember the mode for later shows.
pub fn set_cached_mode(mode: ScreenMode) {
    let raw = match mode {
        ScreenMode::Cursor => 0,
        ScreenMode::Primary => 1,
    };
    SCREEN_MODE.store(raw, Ordering::Relaxed);
}

/// The mode currently in effect.
pub fn cached_mode() -> ScreenMode {
    match SCREEN_MODE.load(Ordering::Relaxed) {
        1 => ScreenMode::Primary,
        _ => ScreenMode::Cursor,
    }
}

/// Whether cursor-based placement works in this session.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct PlacementSupport {
    /// True when the overlay can be moved to the cursor's screen.
    pub supported: bool,
    /// Why it cannot, when it cannot.
    pub reason: Option<String>,
}

/// Decide support from whether the session is Wayland. Native Wayland reports
/// a cursor of (0, 0) and ignores window positions; under XWayland the cursor
/// is only known while it is over an X11 window, so both are unsupported.
pub fn support_for(wayland_session: bool) -> PlacementSupport {
    if wayland_session {
        PlacementSupport {
            supported: false,
            reason: Some(
                "Wayland does not let apps read the cursor position or place their own windows. \
                 The compositor decides where the overlay opens."
                    .to_string(),
            ),
        }
    } else {
        PlacementSupport { supported: true, reason: None }
    }
}

/// Support in the current session.
pub fn current_support() -> PlacementSupport {
    support_for(crate::hotkey::uses_portal())
}

/// What the show path should do with the window position.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PlacementDecision {
    /// Move the window to the cursor's monitor.
    FollowCursor,
    /// Leave the window where it is (today's behaviour).
    Keep,
}

/// Choose between following the cursor and leaving the window alone.
pub fn decide(mode: ScreenMode, support: &PlacementSupport) -> PlacementDecision {
    if mode == ScreenMode::Cursor && support.supported {
        PlacementDecision::FollowCursor
    } else {
        PlacementDecision::Keep
    }
}

/// Bring one Tauri monitor into the shared global space (see module docs).
fn to_monitor_info(monitor: &tauri::Monitor, primary: Option<&tauri::Monitor>) -> MonitorInfo {
    let scale = monitor.scale_factor();
    let is_primary = primary.is_some_and(|p| {
        p.position() == monitor.position() && p.size() == monitor.size()
    });
    let work = monitor.work_area();
    let bounds = Rect {
        x: monitor.position().x,
        y: monitor.position().y,
        width: monitor.size().width,
        height: monitor.size().height,
    };
    let work_area = Rect {
        x: work.position.x,
        y: work.position.y,
        width: work.size.width,
        height: work.size.height,
    };
    if cfg!(target_os = "windows") {
        MonitorInfo { bounds, work_area, scale_factor: scale, is_primary }
    } else {
        MonitorInfo {
            bounds: rect_to_logical(bounds, scale),
            work_area: rect_to_logical(work_area, scale),
            scale_factor: 1.0,
            is_primary,
        }
    }
}

fn rect_to_logical(rect: Rect, scale: f64) -> Rect {
    let scale = if scale.is_finite() && scale > 0.0 { scale } else { 1.0 };
    Rect {
        x: (f64::from(rect.x) / scale).round() as i32,
        y: (f64::from(rect.y) / scale).round() as i32,
        width: (f64::from(rect.width) / scale).round() as u32,
        height: (f64::from(rect.height) / scale).round() as u32,
    }
}

/// Bring the cursor into the shared global space.
fn cursor_point(x: f64, y: f64, primary_scale: f64) -> Point {
    let scale = if cfg!(target_os = "windows") || !(primary_scale.is_finite() && primary_scale > 0.0) {
        1.0
    } else {
        primary_scale
    };
    Point { x: (x / scale).floor() as i32, y: (y / scale).floor() as i32 }
}

/// Move `window` onto the screen chosen by the `window_screen` setting, centred
/// in that screen's usable area, or centre it on its current screen when the
/// setting, the session or a failed lookup says to keep today's behaviour. Call
/// right before `show()`.
pub fn position_before_show(window: &tauri::WebviewWindow) {
    let support = current_support();
    if decide(cached_mode(), &support) == PlacementDecision::FollowCursor {
        match place_on_cursor_monitor(window) {
            Ok(()) => return,
            Err(reason) => tracing::debug!("placement: centring instead: {reason}"),
        }
    } else {
        tracing::debug!(
            "placement: centring on the current screen (mode {:?}, supported {})",
            cached_mode(),
            support.supported
        );
    }
    if let Err(e) = window.center() {
        tracing::debug!("placement: could not centre the window: {e}");
    }
}

/// Centre the settings window on the screen the panel is on, so it opens where
/// the user just was. Falls back to `center()` like [`position_before_show`].
pub fn position_settings_with_panel(settings: &tauri::WebviewWindow, panel: Option<&tauri::WebviewWindow>) {
    let support = current_support();
    if decide(cached_mode(), &support) == PlacementDecision::FollowCursor {
        match place_on_panel_monitor(settings, panel) {
            Ok(()) => return,
            Err(reason) => tracing::debug!("placement: centring settings instead: {reason}"),
        }
    }
    if let Err(e) = settings.center() {
        tracing::debug!("placement: could not centre the settings window: {e}");
    }
}

/// Logical gap between the paste picker and the screen edge or the cursor.
pub const PICKER_MARGIN: f64 = 24.0;

/// What the picker show path should do with the window position.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PickerPlacement {
    /// Place it on the screen chosen by `window_screen`, at the spot.
    Place(ScreenMode),
    /// Leave it alone: the session does not let apps place windows.
    Skip,
}

/// Decide the picker placement. Unlike the panel, primary mode still places
/// the picker (on the primary screen), because its spot is not the centre.
pub fn decide_picker(mode: ScreenMode, support: &PlacementSupport) -> PickerPlacement {
    if support.supported {
        PickerPlacement::Place(mode)
    } else {
        PickerPlacement::Skip
    }
}

/// Move the paste picker to `spot` on the screen chosen by the `window_screen`
/// setting, before it is shown. On Wayland nothing is moved; if the lookup
/// fails the picker is centred on its current screen.
pub fn position_picker_before_show(
    window: &tauri::WebviewWindow,
    spot: placement::Spot,
    size: LogicalSize,
) {
    match decide_picker(cached_mode(), &current_support()) {
        PickerPlacement::Skip => {
            tracing::debug!("placement: picker position left to the compositor");
        }
        PickerPlacement::Place(mode) => {
            if let Err(reason) = place_picker(window, mode, spot, size) {
                tracing::debug!("placement: centring the picker instead: {reason}");
                if let Err(e) = window.center() {
                    tracing::debug!("placement: could not centre the picker: {e}");
                }
            }
        }
    }
}

/// The room the paste picker may take, in logical pixels: the usable area of
/// the screen it will open on, less [`PICKER_MARGIN`] on every side. When the
/// compositor places it (Wayland), the smallest screen is used so it fits on
/// any of them. None when the screens cannot be read.
pub fn picker_area(window: &tauri::WebviewWindow) -> Option<LogicalSize> {
    let monitors = window.available_monitors().ok()?;
    let primary = window.primary_monitor().ok().flatten();
    let infos: Vec<MonitorInfo> =
        monitors.iter().map(|m| to_monitor_info(m, primary.as_ref())).collect();
    let chosen = match decide_picker(cached_mode(), &current_support()) {
        PickerPlacement::Place(mode) => {
            let primary_scale = primary.as_ref().map(|p| p.scale_factor()).unwrap_or(1.0);
            let cursor = window
                .cursor_position()
                .ok()
                .map(|c| cursor_point(c.x, c.y, primary_scale));
            placement::pick_monitor(&infos, cursor, mode).map(|m| area_inside(m, PICKER_MARGIN))
        }
        PickerPlacement::Skip => smallest_area(&infos, PICKER_MARGIN),
    };
    if chosen.is_none() {
        tracing::debug!("placement: no screens reported, the picker keeps its natural size");
    }
    chosen
}

/// A monitor's usable area in logical pixels, less `margin` on each side.
fn area_inside(monitor: &MonitorInfo, margin: f64) -> LogicalSize {
    let scale = if monitor.scale_factor.is_finite() && monitor.scale_factor > 0.0 {
        monitor.scale_factor
    } else {
        1.0
    };
    let area = monitor.usable_area();
    LogicalSize {
        width: (f64::from(area.width) / scale - 2.0 * margin).max(0.0),
        height: (f64::from(area.height) / scale - 2.0 * margin).max(0.0),
    }
}

/// The smallest usable area of all monitors, each less `margin` on every side.
fn smallest_area(monitors: &[MonitorInfo], margin: f64) -> Option<LogicalSize> {
    monitors.iter().map(|m| area_inside(m, margin)).reduce(|a, b| LogicalSize {
        width: a.width.min(b.width),
        height: a.height.min(b.height),
    })
}

fn place_picker(
    window: &tauri::WebviewWindow,
    mode: ScreenMode,
    spot: placement::Spot,
    size: LogicalSize,
) -> Result<(), String> {
    let monitors = window.available_monitors().map_err(|e| format!("monitors: {e}"))?;
    let primary = window.primary_monitor().map_err(|e| format!("primary monitor: {e}"))?;
    let infos: Vec<MonitorInfo> =
        monitors.iter().map(|m| to_monitor_info(m, primary.as_ref())).collect();
    let primary_scale = primary.as_ref().map(|p| p.scale_factor()).unwrap_or(1.0);
    // A missing cursor only matters for cursor mode and the near-cursor spot,
    // which both fall back to the primary screen's bottom centre.
    let cursor = window
        .cursor_position()
        .ok()
        .map(|c| cursor_point(c.x, c.y, primary_scale));
    let (frame, _) = placement::place_window_at(
        &infos,
        cursor,
        mode,
        size,
        spot,
        PICKER_MARGIN,
    )
    .ok_or_else(|| "no monitors reported".to_string())?;
    move_window(window, frame)
}

/// The window's outer size in logical points./// The window's outer size in logical points.
fn logical_outer_size(window: &tauri::WebviewWindow) -> Result<LogicalSize, String> {
    let scale = window.scale_factor().map_err(|e| format!("scale: {e}"))?;
    let outer = window.outer_size().map_err(|e| format!("size: {e}"))?;
    Ok(LogicalSize {
        width: f64::from(outer.width) / scale,
        height: f64::from(outer.height) / scale,
    })
}

fn place_on_cursor_monitor(window: &tauri::WebviewWindow) -> Result<(), String> {
    let monitors = window.available_monitors().map_err(|e| format!("monitors: {e}"))?;
    let primary = window.primary_monitor().map_err(|e| format!("primary monitor: {e}"))?;
    let cursor = window.cursor_position().map_err(|e| format!("cursor: {e}"))?;

    let infos: Vec<MonitorInfo> =
        monitors.iter().map(|m| to_monitor_info(m, primary.as_ref())).collect();
    let primary_scale = primary.as_ref().map(|p| p.scale_factor()).unwrap_or(1.0);
    let point = cursor_point(cursor.x, cursor.y, primary_scale);

    let (frame, _) =
        placement::place_window(&infos, Some(point), ScreenMode::Cursor, logical_outer_size(window)?)
            .ok_or_else(|| "no monitors reported".to_string())?;
    move_window(window, frame)
}

fn place_on_panel_monitor(
    settings: &tauri::WebviewWindow,
    panel: Option<&tauri::WebviewWindow>,
) -> Result<(), String> {
    let panel = panel.ok_or_else(|| "no panel window".to_string())?;
    let monitor = panel
        .current_monitor()
        .map_err(|e| format!("panel monitor: {e}"))?
        .ok_or_else(|| "panel is on no monitor".to_string())?;
    let primary = settings.primary_monitor().map_err(|e| format!("primary monitor: {e}"))?;
    let info = to_monitor_info(&monitor, primary.as_ref());
    let frame = settings_frame(info, logical_outer_size(settings)?);
    move_window(settings, frame)
}

/// Where the settings window goes: centred in the panel monitor's usable area.
fn settings_frame(panel_monitor: MonitorInfo, size: LogicalSize) -> Rect {
    let (width, height) = placement::to_physical(size, panel_monitor.scale_factor);
    placement::center_in(panel_monitor.usable_area(), width, height)
}

/// Set the window's top-left corner to `frame`, in the space described in the
/// module docs. On macOS the move is applied synchronously when on the main
/// thread, so the window never appears at its old position first.
fn move_window(window: &tauri::WebviewWindow, frame: Rect) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    match crate::platform::macos::set_window_top_left_sync(
        window,
        f64::from(frame.x),
        f64::from(frame.y),
    ) {
        Ok(()) => return Ok(()),
        Err(e) => tracing::debug!("placement: synchronous move unavailable ({e}), queueing it"),
    }

    let result = if cfg!(target_os = "windows") {
        window.set_position(tauri::PhysicalPosition::new(frame.x, frame.y))
    } else {
        window.set_position(tauri::LogicalPosition::new(f64::from(frame.x), f64::from(frame.y)))
    };
    result.map_err(|e| format!("set position: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_setting_values() {
        assert_eq!(parse_screen_mode(None), ScreenMode::Cursor);
        assert_eq!(parse_screen_mode(Some("cursor")), ScreenMode::Cursor);
        assert_eq!(parse_screen_mode(Some("primary")), ScreenMode::Primary);
        assert_eq!(parse_screen_mode(Some(" Primary ")), ScreenMode::Primary);
        assert_eq!(parse_screen_mode(Some("garbage")), ScreenMode::Cursor);
        assert_eq!(parse_screen_mode(Some("")), ScreenMode::Cursor);
    }

    #[test]
    fn validates_setting_values() {
        assert!(is_valid_screen_value("cursor"));
        assert!(is_valid_screen_value("primary"));
        assert!(!is_valid_screen_value("Primary"));
        assert!(!is_valid_screen_value("left"));
    }

    #[test]
    fn cache_round_trips() {
        set_cached_mode(ScreenMode::Primary);
        assert_eq!(cached_mode(), ScreenMode::Primary);
        set_cached_mode(ScreenMode::Cursor);
        assert_eq!(cached_mode(), ScreenMode::Cursor);
    }

    #[test]
    fn wayland_is_unsupported_with_reason() {
        let wayland = support_for(true);
        assert!(!wayland.supported);
        assert!(wayland.reason.is_some());
        let other = support_for(false);
        assert!(other.supported);
        assert!(other.reason.is_none());
    }

    #[test]
    fn fallback_decisions() {
        let yes = support_for(false);
        let no = support_for(true);
        assert_eq!(decide(ScreenMode::Cursor, &yes), PlacementDecision::FollowCursor);
        assert_eq!(decide(ScreenMode::Primary, &yes), PlacementDecision::Keep);
        assert_eq!(decide(ScreenMode::Cursor, &no), PlacementDecision::Keep);
        assert_eq!(decide(ScreenMode::Primary, &no), PlacementDecision::Keep);
    }

    #[test]
    fn picker_places_in_both_modes_but_never_on_wayland() {
        let yes = support_for(false);
        let no = support_for(true);
        assert_eq!(decide_picker(ScreenMode::Cursor, &yes), PickerPlacement::Place(ScreenMode::Cursor));
        assert_eq!(decide_picker(ScreenMode::Primary, &yes), PickerPlacement::Place(ScreenMode::Primary));
        assert_eq!(decide_picker(ScreenMode::Cursor, &no), PickerPlacement::Skip);
        assert_eq!(decide_picker(ScreenMode::Primary, &no), PickerPlacement::Skip);
    }

    #[test]
    fn picker_frame_on_a_secondary_logical_monitor() {
        // The glue feeds logical points with a scale of 1.0 outside Windows.
        let infos = [
            MonitorInfo {
                bounds: Rect { x: 0, y: 0, width: 1728, height: 1117 },
                work_area: Rect { x: 0, y: 38, width: 1728, height: 1079 },
                scale_factor: 1.0,
                is_primary: true,
            },
            MonitorInfo {
                bounds: Rect { x: 1728, y: -200, width: 2560, height: 1440 },
                work_area: Rect { x: 1728, y: -175, width: 2560, height: 1415 },
                scale_factor: 1.0,
                is_primary: false,
            },
        ];
        let size = LogicalSize { width: 720.0, height: 220.0 };
        let (frame, chosen) = placement::place_window_at(
            &infos,
            Some(Point { x: 2000, y: 100 }),
            ScreenMode::Cursor,
            size,
            placement::Spot::BottomCenter,
            PICKER_MARGIN,
        )
        .expect("placement");
        assert!(!chosen.is_primary);
        assert_eq!(frame, Rect { x: 1728 + 920, y: -175 + 1415 - 220 - 24, width: 720, height: 220 });
    }

    #[test]
    fn picker_area_is_the_usable_area_less_margins() {
        let retina = MonitorInfo {
            bounds: Rect { x: 0, y: 0, width: 4112, height: 2658 },
            work_area: Rect { x: 0, y: 76, width: 4112, height: 2470 },
            scale_factor: 2.0,
            is_primary: true,
        };
        assert_eq!(area_inside(&retina, PICKER_MARGIN), LogicalSize { width: 2008.0, height: 1187.0 });
        let dell = MonitorInfo {
            bounds: Rect { x: 2056, y: 0, width: 1920, height: 1080 },
            work_area: Rect { x: 0, y: 0, width: 0, height: 0 },
            scale_factor: 0.0,
            is_primary: false,
        };
        // An empty work area falls back to the bounds; a bad scale counts as 1.
        assert_eq!(area_inside(&dell, PICKER_MARGIN), LogicalSize { width: 1872.0, height: 1032.0 });
        assert_eq!(
            smallest_area(&[retina, dell], PICKER_MARGIN),
            Some(LogicalSize { width: 1872.0, height: 1032.0 })
        );
        assert_eq!(smallest_area(&[], PICKER_MARGIN), None);
    }

    #[test]
    fn logical_conversion_divides_by_scale() {
        let r = rect_to_logical(Rect { x: 5120, y: -200, width: 3840, height: 2160 }, 2.0);
        assert_eq!(r, Rect { x: 2560, y: -100, width: 1920, height: 1080 });
        let same = rect_to_logical(Rect { x: 1, y: 2, width: 3, height: 4 }, 0.0);
        assert_eq!(same, Rect { x: 1, y: 2, width: 3, height: 4 });
    }

    #[cfg(not(target_os = "windows"))]
    #[test]
    fn cursor_uses_primary_scale_outside_windows() {
        assert_eq!(cursor_point(6000.0, 300.0, 2.0), Point { x: 3000, y: 150 });
        assert_eq!(cursor_point(-1.5, 10.0, f64::NAN), Point { x: -2, y: 10 });
    }

    #[test]
    fn settings_frame_centres_on_the_panel_monitor() {
        let second = MonitorInfo {
            bounds: Rect { x: 2560, y: 0, width: 1920, height: 1080 },
            work_area: Rect { x: 2560, y: 25, width: 1920, height: 1055 },
            scale_factor: 1.0,
            is_primary: false,
        };
        let frame = settings_frame(second, LogicalSize { width: 540.0, height: 620.0 });
        assert_eq!(frame.width, 540);
        assert_eq!(frame.height, 620);
        assert!(second.work_area.contains(Point { x: frame.x, y: frame.y }));
        assert_eq!(frame.x, 2560 + (1920 - 540) / 2);
    }
}
