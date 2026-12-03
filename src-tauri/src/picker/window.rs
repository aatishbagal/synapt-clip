//! The picker's own window: created on first use, then only shown and hidden.

use serde::Serialize;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use super::settings::{PickerSettings, PickerStyle};

/// Label of the picker window.
pub const LABEL: &str = "paste-picker";

/// Height of the key hint and status line under the clips.
pub const FOOTER_HEIGHT: f64 = 32.0;
/// Space between cells and around the clip area.
pub const GAP: f64 = 8.0;
/// The window is never narrower than this, so the footer line fits.
pub const MIN_WIDTH: f64 = 360.0;
/// Horizontal design: one card per clip, side by side.
const HORIZONTAL_CELL: (f64, f64) = (176.0, 88.0);
/// Vertical design: full-width rows.
const VERTICAL_WIDTH: f64 = 480.0;
const VERTICAL_ROW_HEIGHT: f64 = 56.0;
/// Grid design: up to three cards per row.
const GRID_CELL: (f64, f64) = (176.0, 72.0);
const GRID_COLUMNS: usize = 3;

/// How the picker lays out the clips it shows, and the window size that
/// fits them exactly. The only place picker sizes are defined: the window
/// reads it from the snapshot and never measures itself.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct PickerLayout {
    /// Window width in logical pixels.
    pub width: f64,
    /// Window height in logical pixels, footer included.
    pub height: f64,
    /// Cells per row.
    pub columns: usize,
    /// Rows of cells.
    pub rows: usize,
    /// Width of one cell.
    pub cell_width: f64,
    /// Height of one cell.
    pub cell_height: f64,
}

/// The layout for `style` showing `shown` clips. An empty list keeps room for
/// one cell, where "Nothing copied yet" is shown.
pub fn picker_layout(style: PickerStyle, shown: usize) -> PickerLayout {
    let slots = shown.max(1);
    let (columns, rows, cell_width, cell_height, gap) = match style {
        PickerStyle::Horizontal => (slots, 1, HORIZONTAL_CELL.0, HORIZONTAL_CELL.1, GAP),
        // Rows touch, like the panel's clip list.
        PickerStyle::Vertical => (1, slots, VERTICAL_WIDTH - 2.0 * GAP, VERTICAL_ROW_HEIGHT, 0.0),
        PickerStyle::Grid => {
            let columns = slots.min(GRID_COLUMNS);
            (columns, slots.div_ceil(columns), GRID_CELL.0, GRID_CELL.1, GAP)
        }
    };
    let span = |count: usize, size: f64| count as f64 * size + (count as f64 - 1.0) * gap;
    let width = (span(columns, cell_width) + 2.0 * GAP).max(MIN_WIDTH);
    let height = span(rows, cell_height) + 2.0 * GAP + FOOTER_HEIGHT;
    PickerLayout { width, height, columns, rows, cell_width, cell_height }
}

/// The spot on screen for the configured position.
pub fn spot_for(settings: &PickerSettings) -> synapt_core::placement::Spot {
    use super::settings::PickerPosition;
    use synapt_core::placement::Spot;
    match settings.position {
        PickerPosition::BottomCenter => Spot::BottomCenter,
        PickerPosition::TopCenter => Spot::TopCenter,
        PickerPosition::NearCursor => Spot::NearCursor,
    }
}

/// The picker window, created hidden the first time it is needed.
pub fn ensure(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(window) = app.get_webview_window(LABEL) {
        return Ok(window);
    }
    let layout = picker_layout(PickerStyle::default(), 5);
    let (width, height) = (layout.width, layout.height);
    let window = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("index.html#picker".into()))
        .title("SynaptClip Paste Picker")
        .inner_size(width, height)
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .visible_on_all_workspaces(true)
        .visible(false)
        .focused(false)
        .build()
        .map_err(|e| format!("could not create the picker window: {e}"))?;

    let events_app = app.clone();
    window.on_window_event(move |event| match event {
        tauri::WindowEvent::Focused(false) => super::on_focus_lost(&events_app),
        tauri::WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            super::cancel(&events_app, false);
        }
        _ => {}
    });

    #[cfg(target_os = "macos")]
    {
        let native = window.clone();
        if let Err(e) = app.run_on_main_thread(move || {
            if let Err(e) = crate::platform::macos::configure_overlay_window(&native) {
                tracing::warn!("picker: could not configure the macOS window: {e}");
            }
        }) {
            tracing::warn!("picker: could not schedule window setup: {e}");
        }
    }
    #[cfg(target_os = "windows")]
    crate::platform::paste::hide_from_task_switcher(&window);

    tracing::info!("picker: window created");
    Ok(window)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::picker::settings::PickerPosition;
    use synapt_core::placement::Spot;

    fn size(style: PickerStyle, shown: usize) -> (f64, f64) {
        let l = picker_layout(style, shown);
        (l.width, l.height)
    }

    #[test]
    fn horizontal_is_one_row_of_cards() {
        assert_eq!(size(PickerStyle::Horizontal, 5), (928.0, 136.0));
        assert_eq!(size(PickerStyle::Horizontal, 3), (560.0, 136.0));
        let l = picker_layout(PickerStyle::Horizontal, 4);
        assert_eq!((l.columns, l.rows), (4, 1));
        assert_eq!(l.width, 744.0);
    }

    #[test]
    fn vertical_is_a_list_of_rows() {
        assert_eq!(size(PickerStyle::Vertical, 5), (480.0, 328.0));
        assert_eq!(size(PickerStyle::Vertical, 3), (480.0, 216.0));
        let l = picker_layout(PickerStyle::Vertical, 2);
        assert_eq!((l.columns, l.rows, l.cell_width), (1, 2, 464.0));
    }

    #[test]
    fn grid_is_three_wide() {
        let five = picker_layout(PickerStyle::Grid, 5);
        assert_eq!((five.columns, five.rows), (3, 2));
        assert_eq!((five.width, five.height), (560.0, 200.0));
        let three = picker_layout(PickerStyle::Grid, 3);
        assert_eq!((three.columns, three.rows), (3, 1));
        assert_eq!((three.width, three.height), (560.0, 120.0));
        let two = picker_layout(PickerStyle::Grid, 2);
        assert_eq!((two.columns, two.rows, two.width), (2, 1, 376.0));
    }

    #[test]
    fn fewer_clips_shrink_and_none_keeps_one_slot() {
        for style in [PickerStyle::Horizontal, PickerStyle::Vertical, PickerStyle::Grid] {
            assert_eq!(picker_layout(style, 0), picker_layout(style, 1));
            assert!(picker_layout(style, 1).width >= MIN_WIDTH);
            assert!(size(style, 1).1 <= size(style, 5).1);
            assert!(size(style, 1).0 <= size(style, 5).0);
        }
        // One card never makes a window too narrow for the footer.
        assert_eq!(size(PickerStyle::Horizontal, 1).0, MIN_WIDTH);
    }

    #[test]
    fn positions_map_to_spots() {
        let mut s = PickerSettings::default();
        assert_eq!(spot_for(&s), Spot::BottomCenter);
        s.position = PickerPosition::TopCenter;
        assert_eq!(spot_for(&s), Spot::TopCenter);
        s.position = PickerPosition::NearCursor;
        assert_eq!(spot_for(&s), Spot::NearCursor);
    }
}
