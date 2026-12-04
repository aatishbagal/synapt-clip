//! Hiding the main window so its next show starts from the entrance animation.
//!
//! macOS puts a re-shown window on screen with the last frame it painted before
//! it was hidden, and the webview only replays its entrance once it hears about
//! the focus that follows. A window hidden while fully drawn therefore flashed
//! fully drawn on the next show and then snapped back to replay the entrance.
//! Every hide of the main window goes through [`hide`], which first has the
//! webview drop to the entrance's start state, so the frame left behind is the
//! one the entrance begins from.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use crate::platform::paste::FocusTarget;

use tauri::{Emitter, Manager, WebviewWindow};

/// Event the webview answers by resetting to its entrance start state.
const WILL_HIDE_EVENT: &str = "window:will-hide";

/// Time for the webview to handle the event and paint the reset frame.
const PAINT_DELAY: Duration = Duration::from_millis(60);

/// Bumped on every show, so a hide still waiting out its delay can tell the
/// window was shown again meanwhile and leave it on screen.
static SHOW_GENERATION: AtomicU64 = AtomicU64::new(0);

/// The app that was in front when the panel was last shown, for Enter to
/// paste back into. Memory only.
static PANEL_FOCUS: Mutex<Option<FocusTarget>> = Mutex::new(None);

/// Record that the main window is being shown. Call before every show, while
/// the user's app is still in front.
pub fn note_show() {
    SHOW_GENERATION.fetch_add(1, Ordering::SeqCst);
    let focus = crate::platform::paste::remember_focus();
    *PANEL_FOCUS.lock().unwrap_or_else(|p| p.into_inner()) = focus;
}

/// The app that was in front before the panel was last shown.
pub fn panel_focus() -> Option<FocusTarget> {
    *PANEL_FOCUS.lock().unwrap_or_else(|p| p.into_inner())
}

/// Hide the main window as [`hide`] does and wait until it is gone, so focus
/// can be handed back to another app.
pub async fn hide_and_wait(window: &WebviewWindow) {
    hide(window);
    tokio::time::sleep(PAINT_DELAY + Duration::from_millis(20)).await;
}

/// Reset the webview to its entrance start state, then hide the window.
pub fn hide(window: &WebviewWindow) {
    // A tutorial in the panel ends with it, so the shortcut opens Quick Paste.
    crate::practice::end_for_window(window.app_handle(), window.label());
    let generation = SHOW_GENERATION.load(Ordering::SeqCst);
    if let Err(e) = window.emit(WILL_HIDE_EVENT, ()) {
        tracing::warn!("could not emit {WILL_HIDE_EVENT}: {e}");
    }
    let window = window.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(PAINT_DELAY).await;
        if SHOW_GENERATION.load(Ordering::SeqCst) != generation {
            return;
        }
        if let Err(e) = window.hide() {
            tracing::warn!("could not hide the main window: {e}");
        }
    });
}
