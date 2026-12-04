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
/// Cards never get narrower than this when a screen is too small for the full
/// width; past it the clips scroll instead.
pub const MIN_CELL_WIDTH: f64 = 136.0;
/// Room left for a scrollbar along a scrolling edge, so it never covers a clip.
pub const SCROLLBAR_ROOM: f64 = 12.0;
/// Horizontal design: one card per clip, side by side.
const HORIZONTAL_CELL: (f64, f64) = (176.0, 88.0);
/// Vertical design: full-width rows.
const VERTICAL_WIDTH: f64 = 480.0;
const VERTICAL_ROW_HEIGHT: f64 = 56.0;
/// Grid design: always three cards per row.
const GRID_CELL: (f64, f64) = (176.0, 72.0);
const GRID_COLUMNS: usize = 3;

/// How the picker lays out the clips it shows, and the window size that
/// fits them. The only place picker sizes are defined: the window reads it
/// from the snapshot and never measures itself.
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
    /// The clips are wider than the window and scroll sideways.
    pub scroll_x: bool,
    /// The clips are taller than the window and scroll up and down.
    pub scroll_y: bool,
}

/// The layout for `style` showing `shown` clips. An empty list keeps room for
/// one cell, where "Nothing copied yet" is shown.
///
/// `area` is the most room the window may take: the usable area of its screen
/// less the margins, or None when it is not known. When the natural size does
/// not fit, cards narrow down to [`MIN_CELL_WIDTH`], then the clip area
/// scrolls, so the window never leaves the area.
pub fn picker_layout(
    style: PickerStyle,
    shown: usize,
    area: Option<synapt_core::placement::LogicalSize>,
) -> PickerLayout {
    let slots = shown.max(1);
    let (columns, rows, mut cell_width, cell_height, gap) = match style {
        PickerStyle::Horizontal => (slots, 1, HORIZONTAL_CELL.0, HORIZONTAL_CELL.1, GAP),
        // Rows touch, like the panel's clip list.
        PickerStyle::Vertical => (1, slots, VERTICAL_WIDTH - 2.0 * GAP, VERTICAL_ROW_HEIGHT, 0.0),
        PickerStyle::Grid => {
            (GRID_COLUMNS, slots.div_ceil(GRID_COLUMNS), GRID_CELL.0, GRID_CELL.1, GAP)
        }
    };
    let span = |count: usize, size: f64, gap: f64| count as f64 * size + (count as f64 - 1.0) * gap;
    let natural_width = |cell: f64| span(columns, cell, gap) + 2.0 * GAP;
    let content_height = span(rows, cell_height, gap) + 2.0 * GAP + FOOTER_HEIGHT;

    // Too small to reason about: keep the natural size.
    let area = area.filter(|a| a.width >= MIN_WIDTH && a.height >= FOOTER_HEIGHT + 2.0 * GAP + cell_height);
    let (max_width, max_height) = area.map_or((f64::INFINITY, f64::INFINITY), |a| (a.width, a.height));

    if natural_width(cell_width) > max_width {
        let fitted = match style {
            // Rows fill whatever width there is.
            PickerStyle::Vertical => max_width - 2.0 * GAP,
            _ => ((max_width - 2.0 * GAP - (columns as f64 - 1.0) * gap) / columns as f64).floor(),
        };
        cell_width = fitted.max(MIN_CELL_WIDTH).min(cell_width);
    }
    let scroll_x = natural_width(cell_width) > max_width;
    let mut width = natural_width(cell_width).max(MIN_WIDTH).min(max_width);
    let mut height = content_height + if scroll_x { SCROLLBAR_ROOM } else { 0.0 };
    let scroll_y = height > max_height;
    if scroll_y {
        height = max_height;
        width = (width + SCROLLBAR_ROOM).min(max_width);
    }
    PickerLayout { width, height, columns, rows, cell_width, cell_height, scroll_x, scroll_y }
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
    let layout = picker_layout(PickerStyle::default(), super::settings::DEFAULT_COUNT, None);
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
    use crate::picker::settings::{PickerPosition, ALLOWED_COUNTS};
    use synapt_core::placement::{LogicalSize, Spot};

    const STYLES: [PickerStyle; 3] = [PickerStyle::Horizontal, PickerStyle::Vertical, PickerStyle::Grid];

    fn size(style: PickerStyle, shown: usize) -> (f64, f64) {
        let l = picker_layout(style, shown, None);
        (l.width, l.height)
    }

    fn area(width: f64, height: f64) -> Option<LogicalSize> {
        Some(LogicalSize { width, height })
    }

    #[test]
    fn horizontal_is_one_row_of_cards() {
        assert_eq!(size(PickerStyle::Horizontal, 3), (560.0, 136.0));
        assert_eq!(size(PickerStyle::Horizontal, 6), (1112.0, 136.0));
        assert_eq!(size(PickerStyle::Horizontal, 9), (1664.0, 136.0));
        let l = picker_layout(PickerStyle::Horizontal, 4, None);
        assert_eq!((l.columns, l.rows), (4, 1));
        assert_eq!(l.width, 744.0);
    }

    #[test]
    fn vertical_is_a_list_of_rows() {
        assert_eq!(size(PickerStyle::Vertical, 3), (480.0, 216.0));
        assert_eq!(size(PickerStyle::Vertical, 6), (480.0, 384.0));
        assert_eq!(size(PickerStyle::Vertical, 9), (480.0, 552.0));
        let l = picker_layout(PickerStyle::Vertical, 2, None);
        assert_eq!((l.columns, l.rows, l.cell_width), (1, 2, 464.0));
    }

    #[test]
    fn grid_is_always_three_wide() {
        for (shown, rows, height) in [(3, 1, 120.0), (6, 2, 200.0), (9, 3, 280.0)] {
            let l = picker_layout(PickerStyle::Grid, shown, None);
            assert_eq!((l.columns, l.rows, l.width, l.height), (3, rows, 560.0, height));
        }
        // A partial last row keeps three columns; the empty cells stay empty.
        let two = picker_layout(PickerStyle::Grid, 2, None);
        assert_eq!((two.columns, two.rows, two.width, two.cell_width), (3, 1, 560.0, 176.0));
        let seven = picker_layout(PickerStyle::Grid, 7, None);
        assert_eq!((seven.columns, seven.rows, seven.cell_width), (3, 3, 176.0));
    }

    #[test]
    fn fewer_clips_shrink_and_none_keeps_one_slot() {
        for style in STYLES {
            assert_eq!(picker_layout(style, 0, None), picker_layout(style, 1, None));
            assert!(picker_layout(style, 1, None).width >= MIN_WIDTH);
            assert!(size(style, 1).1 <= size(style, 9).1);
            assert!(size(style, 1).0 <= size(style, 9).0);
        }
        // One card never makes a window too narrow for the footer.
        assert_eq!(size(PickerStyle::Horizontal, 1).0, MIN_WIDTH);
    }

    #[test]
    fn a_roomy_screen_changes_nothing() {
        // The smallest screen on the development Mac, 1920x1080, less 24px margins.
        let roomy = area(1872.0, 1032.0);
        for style in STYLES {
            for count in ALLOWED_COUNTS {
                let fitted = picker_layout(style, count, roomy);
                assert_eq!(fitted, picker_layout(style, count, None), "{style:?} {count}");
                assert!(!fitted.scroll_x && !fitted.scroll_y);
            }
        }
    }

    #[test]
    fn nine_cards_narrow_before_they_scroll() {
        // 1366 wide less margins: narrower cards, no scrolling.
        let l = picker_layout(PickerStyle::Horizontal, 9, area(1318.0, 720.0));
        assert!(l.cell_width < 176.0 && l.cell_width >= MIN_CELL_WIDTH, "{}", l.cell_width);
        assert!(!l.scroll_x);
        assert!(l.width <= 1318.0);
        // 1280 wide less margins: the narrowest cards still do not fit, so the strip scrolls.
        let l = picker_layout(PickerStyle::Horizontal, 9, area(1232.0, 720.0));
        assert_eq!(l.cell_width, MIN_CELL_WIDTH);
        assert!(l.scroll_x && !l.scroll_y);
        assert_eq!(l.width, 1232.0);
        assert_eq!(l.height, 136.0 + SCROLLBAR_ROOM);
    }

    #[test]
    fn sizes_stay_inside_a_small_test_screen() {
        // 1024x600 less margins, with a taskbar.
        let small = LogicalSize { width: 976.0, height: 500.0 };
        for style in STYLES {
            for count in ALLOWED_COUNTS {
                for shown in 0..=count {
                    let l = picker_layout(style, shown, Some(small));
                    assert!(l.width <= small.width, "{style:?} {shown}: {}", l.width);
                    assert!(l.height <= small.height, "{style:?} {shown}: {}", l.height);
                    assert!(l.cell_width >= MIN_CELL_WIDTH.min(176.0) || style == PickerStyle::Vertical);
                }
            }
        }
        let tall = picker_layout(PickerStyle::Vertical, 9, Some(small));
        assert!(tall.scroll_y && !tall.scroll_x);
        assert_eq!(tall.height, 500.0);
    }

    #[test]
    fn an_unusable_area_is_ignored() {
        for style in STYLES {
            assert_eq!(picker_layout(style, 9, area(100.0, 40.0)), picker_layout(style, 9, None));
        }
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
