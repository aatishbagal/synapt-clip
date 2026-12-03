//! The picker's own window: created on first use, then only shown and hidden.

use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use super::settings::{PickerSettings, PickerStyle};

/// Label of the picker window.
pub const LABEL: &str = "paste-picker";

/// Fixed window size per style and count, in logical pixels. Prompt 5 replaces
/// these with the sizes of the final designs.
pub fn picker_size(style: PickerStyle, count: usize) -> (f64, f64) {
    // The test view shows one 48 px list row per clip plus a footer.
    let rows = count.max(1) as f64;
    let height = 44.0 + rows * 48.0;
    match style {
        PickerStyle::Horizontal => (720.0, height),
        PickerStyle::Vertical => (440.0, height),
        PickerStyle::Grid => (560.0, 320.0),
    }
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
    let (width, height) = picker_size(PickerStyle::default(), 5);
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

    #[test]
    fn sizes_are_fixed_per_style_and_grow_with_count() {
        let (w3, h3) = picker_size(PickerStyle::Vertical, 3);
        let (w5, h5) = picker_size(PickerStyle::Vertical, 5);
        assert_eq!(w3, w5);
        assert!(h5 > h3);
        assert_eq!(picker_size(PickerStyle::Grid, 3), picker_size(PickerStyle::Grid, 5));
        assert!(picker_size(PickerStyle::Horizontal, 0).1 > 64.0);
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
