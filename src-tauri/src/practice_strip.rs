//! The practice Quick Paste strip: a display-only window that shows the
//! tutorial's made-up clips where Quick Paste itself would open, with the same
//! size, design and position.
//!
//! It is not the Quick Paste window and shares nothing with it but the sizing
//! and placement code. It never takes focus (the tutorial's window keeps it, so
//! practice presses keep coming there), lets clicks through, and holds no
//! clips: the page draws the fake clips from the tutorial's own list. It is
//! shown only while practice runs for the window asking, and hidden whenever
//! practice ends.

use std::sync::atomic::{AtomicU64, Ordering};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use crate::picker::settings::PickerStyle;
use crate::picker::window::{picker_layout, spot_for, PickerLayout};

/// Label of the practice strip window.
pub const LABEL: &str = "quickpaste-practice";

/// Event carrying a [`PracticeStrip`] to the strip window.
pub const STRIP_EVENT: &str = "quickpaste-practice:strip";

/// What the strip window draws.
#[derive(Debug, Clone, Serialize)]
pub struct PracticeStrip {
    /// Increases each time the strip opens, so cells from an earlier open are not reused.
    pub generation: u64,
    /// Design from Settings.
    pub style: PickerStyle,
    /// Number of made-up clips, the count from Settings.
    pub count: usize,
    /// Size and cells, as Quick Paste would use on this screen.
    pub layout: PickerLayout,
    /// The highlighted clip.
    pub selected: usize,
    /// The tutorial window's theme: `light` or `dark`.
    pub theme: &'static str,
}

static GENERATION: AtomicU64 = AtomicU64::new(0);

/// The theme to draw with: the tutorial page's resolved theme, dark by default.
pub fn theme_name(theme: &str) -> &'static str {
    if theme == "light" {
        "light"
    } else {
        "dark"
    }
}

/// The highlighted clip, kept inside the clips shown.
pub fn clamp_selected(selected: usize, count: usize) -> usize {
    selected.min(count.saturating_sub(1))
}

/// The strip window, created hidden the first time practice starts so its page
/// is loaded before the first press.
pub fn ensure(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(window) = app.get_webview_window(LABEL) {
        return Ok(window);
    }
    let layout = picker_layout(PickerStyle::default(), crate::picker::settings::DEFAULT_COUNT, None);
    let window = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("index.html#quickpaste-practice".into()))
        .title("SynaptClip Quick Paste practice")
        .inner_size(layout.width, layout.height)
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .visible_on_all_workspaces(true)
        .visible(false)
        .focused(false)
        .focusable(false)
        .build()
        .map_err(|e| format!("could not create the practice window: {e}"))?;
    if let Err(e) = window.set_ignore_cursor_events(true) {
        tracing::debug!("practice: could not let clicks through the strip: {e}");
    }

    #[cfg(target_os = "macos")]
    {
        let native = window.clone();
        if let Err(e) = app.run_on_main_thread(move || {
            if let Err(e) = crate::platform::macos::configure_overlay_window(&native) {
                tracing::warn!("practice: could not configure the macOS window: {e}");
            }
        }) {
            tracing::warn!("practice: could not schedule window setup: {e}");
        }
    }
    #[cfg(target_os = "windows")]
    crate::platform::paste::hide_from_task_switcher(&window);

    tracing::debug!("practice: strip window created");
    Ok(window)
}

/// Show the strip with `selected` highlighted, opening it where Quick Paste
/// would open when it is hidden, or only moving the highlight when it is shown.
pub fn show(app: &AppHandle, selected: usize, theme: &str) -> Result<(), String> {
    let window = ensure(app)?;
    let settings = crate::picker::settings::cached();
    let count = settings.count;
    let opening = !window.is_visible().unwrap_or(false);
    let generation = if opening {
        GENERATION.fetch_add(1, Ordering::SeqCst) + 1
    } else {
        GENERATION.load(Ordering::SeqCst)
    };
    let layout = picker_layout(settings.style, count, crate::window_placement::picker_area(&window));
    let strip = PracticeStrip {
        generation,
        style: settings.style,
        count,
        layout,
        selected: clamp_selected(selected, count),
        theme: theme_name(theme),
    };
    if let Err(e) = app.emit_to(LABEL, STRIP_EVENT, &strip) {
        tracing::debug!("practice: could not update the strip: {e}");
    }
    if !opening {
        return Ok(());
    }
    let spot = spot_for(&settings);
    let shown = window.clone();
    app.run_on_main_thread(move || {
        let (width, height) = (layout.width, layout.height);
        if let Err(e) = shown.set_size(tauri::LogicalSize::new(width, height)) {
            tracing::debug!("practice: could not size the strip: {e}");
        }
        crate::window_placement::position_picker_before_show(
            &shown,
            spot,
            synapt_core::placement::LogicalSize { width, height },
        );
        // Not focusable, so this orders it in front without taking focus.
        if let Err(e) = shown.show() {
            tracing::warn!("practice: could not show the strip: {e}");
        }
    })
    .map_err(|e| format!("could not show the practice strip: {e}"))
}

/// Hide the strip if it is shown.
pub fn hide(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(LABEL) {
        if window.is_visible().unwrap_or(false) {
            if let Err(e) = window.hide() {
                tracing::debug!("practice: could not hide the strip: {e}");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_strip_draws_light_only_when_asked() {
        assert_eq!(theme_name("light"), "light");
        assert_eq!(theme_name("dark"), "dark");
        assert_eq!(theme_name("system"), "dark");
        assert_eq!(theme_name(""), "dark");
    }

    #[test]
    fn the_highlight_stays_on_a_clip_shown() {
        assert_eq!(clamp_selected(0, 6), 0);
        assert_eq!(clamp_selected(5, 6), 5);
        assert_eq!(clamp_selected(8, 6), 5);
        assert_eq!(clamp_selected(3, 0), 0);
    }
}
