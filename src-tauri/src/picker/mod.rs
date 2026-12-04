//! The paste picker: a small floating window, opened by its own global
//! shortcut, that pastes one of the newest clips into the app the user was
//! typing in.
//!
//! The list is read once from the database when the picker opens and kept in
//! memory until it closes. The window gets previews only and answers with an
//! index; nothing here writes to the database or reads the network.

pub mod items;
pub mod settings;
pub mod window;

use std::sync::{Mutex, OnceLock};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use items::{ItemRules, PickerItem, SnapshotEntry};
use settings::PickerStyle;

/// Event carrying a fresh [`PickerSnapshot`] each time the picker opens.
pub const OPEN_EVENT: &str = "picker:open";
/// Event telling an open picker that its shortcut was pressed again.
pub const FORWARD_EVENT: &str = "picker:forward";
/// Event telling an open picker that the shortcut's modifiers were let go.
pub const RELEASED_EVENT: &str = "picker:modifiers-released";

/// How often the modifier keys are checked while the picker waits for them.
const RELEASE_POLL_INTERVAL: std::time::Duration = std::time::Duration::from_millis(20);
/// Longest time the release is watched natively; the window's own key-up
/// handling still works after that.
const RELEASE_WATCH_LIMIT: std::time::Duration = std::time::Duration::from_secs(10);

/// Whether the shortcut's modifiers were still down when the picker opened.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum HeldState {
    /// Still down: letting go confirms.
    Held,
    /// Already up: the picker waits for Enter, a click or Escape.
    Released,
    /// The session cannot read the key state (Wayland).
    Unknown,
}

/// Map the native key state to the picker's held state.
pub fn held_state(modifiers_held: Option<bool>) -> HeldState {
    match modifiers_held {
        Some(true) => HeldState::Held,
        Some(false) => HeldState::Released,
        None => HeldState::Unknown,
    }
}

/// Status of the picker shortcut, shown by the Settings screen.
#[derive(Debug, Clone, Serialize)]
pub struct PickerStatus {
    /// Whether the shortcut is live.
    pub registered: bool,
    /// Whether the Wayland desktop owns the binding.
    pub wayland: bool,
    /// The shortcut in effect or requested.
    pub hotkey: Option<String>,
    /// A short reason when it is not registered.
    pub reason: Option<String>,
}

/// Build the status from the slot's shortcut state.
pub fn status_from(info: crate::hotkey::HotkeyInfo) -> PickerStatus {
    let reason = if info.registered {
        None
    } else {
        Some(info.error.unwrap_or_else(|| "The shortcut is not registered".to_string()))
    };
    PickerStatus {
        registered: info.registered,
        wayland: info.wayland,
        hotkey: info.trigger,
        reason,
    }
}

/// What the picker window is given when it opens.
#[derive(Debug, Clone, Serialize)]
pub struct PickerSnapshot {
    /// Increases on every open, so the window can ignore stale messages.
    pub generation: u64,
    /// The clips, newest first.
    pub items: Vec<PickerItem>,
    /// The configured style.
    pub style: PickerStyle,
    /// `KeyboardEvent.code` of the shortcut's main key, which moves forward.
    pub forward_code: Option<String>,
    /// Whether adding Shift to the shortcut moves back. False when the
    /// shortcut itself uses Shift.
    pub shift_reverses: bool,
    /// Shortcut presses received since this open began.
    pub forwards: u32,
    /// Whether choosing also pastes.
    pub auto_paste: bool,
    /// Whether the shortcut's modifiers were down when the picker opened.
    pub held: HeldState,
    /// Why choosing will only copy, when it will.
    pub paste_note: Option<String>,
    /// How the clips are laid out, and the window size that fits them.
    pub layout: window::PickerLayout,
}

/// The `KeyboardEvent.code` of a stored shortcut's main key, such as `KeyV`.
pub fn forward_code(hotkey: &str) -> Option<String> {
    hotkey
        .trim()
        .parse::<tauri_plugin_global_shortcut::Shortcut>()
        .ok()
        .map(|s| s.key.to_string())
}

/// Whether Shift is free to reverse the picker: true unless the stored
/// shortcut already includes Shift.
pub fn shift_reverses(hotkey: &str) -> bool {
    hotkey
        .trim()
        .parse::<tauri_plugin_global_shortcut::Shortcut>()
        .map(|s| !s.mods.contains(tauri_plugin_global_shortcut::Modifiers::SHIFT))
        .unwrap_or(true)
}

/// Where the picker is in its open and close cycle.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Phase {
    /// Hidden.
    #[default]
    Closed,
    /// Reading clips and preparing the window.
    Opening,
    /// Visible and waiting for a choice.
    Open,
    /// A choice is being copied and pasted; focus changes are expected.
    Choosing,
}

#[derive(Default)]
struct Session {
    phase: Phase,
    generation: u64,
    forwards: u32,
    entries: Vec<SnapshotEntry>,
    snapshot: Option<PickerSnapshot>,
    /// The app or window to give focus back to.
    focus: Option<crate::platform::paste::FocusTarget>,
}

fn session() -> &'static Mutex<Session> {
    static SESSION: OnceLock<Mutex<Session>> = OnceLock::new();
    SESSION.get_or_init(|| Mutex::new(Session::default()))
}

fn with_session<T>(f: impl FnOnce(&mut Session) -> T) -> T {
    f(&mut session().lock().unwrap_or_else(|p| p.into_inner()))
}

/// What a press of the picker shortcut should do in the current phase.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PressAction {
    /// Start opening the picker.
    Open,
    /// Move the highlight forward.
    Forward,
    /// Ignore it: a choice is being pasted.
    Ignore,
}

/// Decide what a shortcut press does.
pub fn press_action(phase: Phase) -> PressAction {
    match phase {
        Phase::Closed => PressAction::Open,
        Phase::Opening | Phase::Open => PressAction::Forward,
        Phase::Choosing => PressAction::Ignore,
    }
}

/// Handle a press of the picker shortcut.
pub fn on_hotkey(app: &AppHandle, token: Option<String>, timestamp: u32) {
    let action = with_session(|s| {
        let action = press_action(s.phase);
        match action {
            PressAction::Open => {
                s.phase = Phase::Opening;
                s.generation += 1;
                s.forwards = 0;
                // Before anything is shown, while the user's app is still in front.
                s.focus = crate::platform::paste::remember_focus();
            }
            PressAction::Forward => s.forwards += 1,
            PressAction::Ignore => {}
        }
        action
    });
    match action {
        PressAction::Open => {
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                if let Err(error) = open(&app, token, timestamp).await {
                    tracing::warn!("picker: could not open: {error}");
                    with_session(|s| s.phase = Phase::Closed);
                }
            });
        }
        PressAction::Forward => {
            if let Err(e) = app.emit_to(window::LABEL, FORWARD_EVENT, ()) {
                tracing::debug!("picker: could not forward the shortcut: {e}");
            }
        }
        PressAction::Ignore => {}
    }
}

async fn open(app: &AppHandle, token: Option<String>, timestamp: u32) -> Result<(), String> {
    let settings = settings::cached();
    let rules = ItemRules {
        count: settings.count,
        include_pinned: settings.include_pinned,
        include_received: settings.include_received,
    };
    let state = app.state::<crate::AppState>();
    let clips = state
        .db
        .get_picker_clips(rules.count as i64, rules.include_pinned, rules.include_received)
        .await
        .map_err(|e| format!("could not read clips: {e}"))?;
    let (entries, items) = items::build_items(clips, &rules, chrono::Utc::now());
    let item_count = items.len();

    let window = window::ensure(app)?;
    // Sized for the screen it opens on, before it is placed and shown.
    let area = crate::window_placement::picker_area(&window);
    let layout = window::picker_layout(settings.style, item_count, area);
    let support = crate::platform::paste::support();
    let held = held_state(crate::platform::paste::modifiers_held());
    let paste_note = if !settings.auto_paste {
        Some(crate::platform::paste::AUTO_PASTE_OFF_REASON.to_string())
    } else {
        support.reason
    };
    let snapshot = with_session(|s| {
        let snapshot = PickerSnapshot {
            generation: s.generation,
            items,
            style: settings.style,
            forward_code: forward_code(&settings.hotkey),
            shift_reverses: shift_reverses(&settings.hotkey),
            forwards: s.forwards,
            auto_paste: settings.auto_paste,
            held,
            paste_note,
            layout,
        };
        s.entries = entries;
        s.snapshot = Some(snapshot.clone());
        snapshot
    });
    if let Err(e) = app.emit_to(window::LABEL, OPEN_EVENT, &snapshot) {
        tracing::debug!("picker: could not send the list yet: {e}");
    }

    let (width, height) = (layout.width, layout.height);
    let spot = window::spot_for(&settings);
    let shown = window.clone();
    app.run_on_main_thread(move || {
        if let Err(e) = shown.set_size(tauri::LogicalSize::new(width, height)) {
            tracing::debug!("picker: could not size the window: {e}");
        }
        crate::window_placement::position_picker_before_show(
            &shown,
            spot,
            synapt_core::placement::LogicalSize { width, height },
        );
        present(&shown, token, timestamp);
        with_session(|s| {
            if s.phase == Phase::Opening {
                s.phase = Phase::Open;
            }
        });
    })
    .map_err(|e| format!("could not show the picker: {e}"))?;
    tracing::debug!("picker: opened with {item_count} items");
    if held == HeldState::Held {
        watch_release(app.clone(), snapshot.generation);
    }
    Ok(())
}

/// Watch the physical modifier keys while the picker is open and tell the
/// window when they go up. The window also sees the key-up itself once it has
/// focus; this covers a release that happens before it does.
fn watch_release(app: AppHandle, generation: u64) {
    tauri::async_runtime::spawn(async move {
        let start = std::time::Instant::now();
        while start.elapsed() < RELEASE_WATCH_LIMIT {
            let current = with_session(|s| {
                s.generation == generation && matches!(s.phase, Phase::Opening | Phase::Open)
            });
            if !current {
                return;
            }
            let held = tokio::task::spawn_blocking(crate::platform::paste::modifiers_held)
                .await
                .unwrap_or(None);
            if held == Some(false) {
                if let Err(e) = app.emit_to(window::LABEL, RELEASED_EVENT, generation) {
                    tracing::debug!("picker: could not report the release: {e}");
                }
                return;
            }
            tokio::time::sleep(RELEASE_POLL_INTERVAL).await;
        }
    });
}

/// Show and focus the window, using the Wayland activation token when there is one.
fn present(window: &tauri::WebviewWindow, token: Option<String>, timestamp: u32) {
    #[cfg(target_os = "linux")]
    if crate::hotkey::uses_portal() {
        use gtk::prelude::*;
        if let Ok(gtk_window) = window.gtk_window() {
            if let Some(token) = token.as_deref() {
                gtk_window.set_startup_id(token);
            }
            gtk_window.present_with_time(timestamp);
            return;
        }
    }
    let _ = (token, timestamp);
    if let Err(e) = window.show() {
        tracing::warn!("picker: could not show the window: {e}");
    }
    if let Err(e) = window.set_focus() {
        tracing::debug!("picker: could not focus the window: {e}");
    }
}

/// Hide the window without changing the phase.
fn hide_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(window::LABEL) {
        if let Err(e) = window.hide() {
            tracing::warn!("picker: could not hide the window: {e}");
        }
    }
}

/// Hide the window and forget the list. Returns the focus target it held.
fn close(app: &AppHandle) -> Option<crate::platform::paste::FocusTarget> {
    let focus = with_session(|s| {
        s.phase = Phase::Closed;
        s.entries.clear();
        s.snapshot = None;
        s.focus.take()
    });
    hide_window(app);
    focus
}

/// Close the picker without choosing. `restore_focus` is true when the user
/// cancelled from the picker (Escape), false when focus already went elsewhere.
pub fn cancel(app: &AppHandle, restore_focus: bool) {
    let focus = close(app);
    tracing::debug!("picker: cancelled");
    if let (true, Some(target)) = (restore_focus, focus) {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            if let Err(e) = crate::platform::paste::restore_focus(&app, target).await {
                tracing::debug!("picker: could not restore focus after cancel: {e}");
            }
        });
    }
}

/// Losing focus closes the picker, unless a choice is being pasted.
pub fn on_focus_lost(app: &AppHandle) {
    if with_session(|s| s.phase == Phase::Open) {
        cancel(app, false);
    }
}

/// The list for the current open, for a window that loaded after it was sent.
pub fn current_snapshot() -> Option<PickerSnapshot> {
    with_session(|s| {
        let forwards = s.forwards;
        s.snapshot.clone().map(|mut snap| {
            snap.forwards = forwards;
            snap
        })
    })
}

/// Resolve a chosen index against the open list, or None if it is not in it.
pub fn resolve(entries: &[SnapshotEntry], index: usize) -> Option<&SnapshotEntry> {
    entries.get(index)
}

/// Take the chosen entry and mark the picker as choosing. Refuses when the
/// picker is not open or the index is outside the list.
fn begin_choice(
    index: usize,
) -> Result<(SnapshotEntry, Option<crate::platform::paste::FocusTarget>), String> {
    with_session(|s| {
        if s.phase != Phase::Open && s.phase != Phase::Opening {
            return Err("The paste picker is not open".to_string());
        }
        let entry = resolve(&s.entries, index)
            .cloned()
            .ok_or_else(|| format!("No clip at position {index}"))?;
        s.phase = Phase::Choosing;
        Ok((entry, s.focus))
    })
}

/// The outcome of choosing a clip.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "outcome", rename_all = "snake_case")]
pub enum ChooseResult {
    /// The clip was copied and the paste keystroke was sent to the previous
    /// app. Whether it pasted cannot be verified.
    Pasted,
    /// The clip is on the clipboard, but no keystroke was sent.
    CopiedOnly {
        /// Why no keystroke was sent.
        reason: String,
    },
    /// The clip is on the clipboard; pasting needs a permission the user can grant.
    PermissionRequired {
        /// What to grant.
        reason: String,
    },
    /// Nothing was copied.
    Failed {
        /// What went wrong.
        reason: String,
    },
}

/// Copy the chosen clip and, where possible, paste it into the previous app.
pub async fn choose(app: &AppHandle, index: usize) -> Result<ChooseResult, String> {
    use crate::platform::paste::{self, PasteDecision};

    let (entry, focus) = begin_choice(index)?;
    let settings = settings::cached();
    let support = paste::support();
    let decision = paste::decide(
        paste::current_platform(),
        settings.auto_paste,
        support.permission_granted,
        focus.is_some(),
    );

    let state = app.state::<crate::AppState>();
    let copy = |text: String| {
        crate::clipboard::self_copy::copy_text(&state.self_copy, &state.clipboard_writer, text)
    };

    let target = match decision {
        PasteDecision::Send => focus,
        PasteDecision::CopyOnly(_) | PasteDecision::NeedsPermission => None,
    };
    let Some(target) = target else {
        // Copy only: the picker stays up to show why.
        let result = match copy(entry.content).await {
            Err(reason) => ChooseResult::Failed { reason },
            Ok(()) => copy_only_result(decision),
        };
        with_session(|s| {
            if s.phase == Phase::Choosing {
                s.phase = Phase::Open;
            }
        });
        // Debug only: choosing must not write to disk through the log.
        tracing::debug!("picker: clip copied without paste ({})", outcome_name(&result));
        return Ok(result);
    };

    hide_window(app);
    let result = paste_into(app, target, entry, copy).await;
    close(app);
    tracing::debug!("picker: {}", outcome_name(&result));
    Ok(result)
}

/// What a choice that only copied reports, for a decision that sends nothing.
fn copy_only_result(decision: crate::platform::paste::PasteDecision) -> ChooseResult {
    use crate::platform::paste::{self, PasteDecision};
    match decision {
        PasteDecision::NeedsPermission => ChooseResult::PermissionRequired {
            reason: paste::PERMISSION_REASON.to_string(),
        },
        PasteDecision::CopyOnly(reason) => ChooseResult::CopiedOnly { reason },
        PasteDecision::Send => ChooseResult::CopiedOnly {
            reason: paste::NO_TARGET_REASON.to_string(),
        },
    }
}

/// Enter in the panel with panel_enter_action set to paste: copy the clip,
/// hide the panel, give focus back to the app that was in front before the
/// panel opened, and send the paste, through the same steps as the picker.
/// When paste is not possible the clip is copied, the panel stays, and the
/// result says why.
pub async fn paste_from_panel(app: &AppHandle, id: i64, content: String) -> ChooseResult {
    use crate::platform::paste::{self, PasteDecision};

    let focus = crate::entrance::panel_focus();
    let support = paste::support();
    // Choosing Paste for Enter is the request to paste; the picker's own
    // auto-paste switch does not apply to the panel.
    let decision =
        paste::decide(paste::current_platform(), true, support.permission_granted, focus.is_some());
    let state = app.state::<crate::AppState>();
    let copy = |text: String| {
        crate::clipboard::self_copy::copy_text(&state.self_copy, &state.clipboard_writer, text)
    };
    let entry = SnapshotEntry { id, content };
    let target = match decision {
        PasteDecision::Send => focus,
        PasteDecision::CopyOnly(_) | PasteDecision::NeedsPermission => None,
    };
    let Some(target) = target else {
        let result = match copy(entry.content).await {
            Err(reason) => ChooseResult::Failed { reason },
            Ok(()) => copy_only_result(decision),
        };
        tracing::debug!("panel: clip copied without paste ({})", outcome_name(&result));
        return result;
    };
    if let Some(window) = app.get_webview_window("main") {
        crate::entrance::hide_and_wait(&window).await;
    }
    let result = paste_into(app, target, entry, copy).await;
    // Debug only: a paste must not write to disk through the log.
    tracing::debug!("panel: {}", outcome_name(&result));
    result
}

/// Copy, give focus back to `target`, wait for the modifiers and send the
/// paste keystroke. The picker is already hidden. Never claims more than
/// "paste sent".
async fn paste_into<F, Fut>(
    app: &AppHandle,
    target: crate::platform::paste::FocusTarget,
    entry: SnapshotEntry,
    copy: F,
) -> ChooseResult
where
    F: FnOnce(String) -> Fut,
    Fut: std::future::Future<Output = Result<(), String>>,
{
    use crate::platform::paste::{self, WaitOutcome};
    {
        if let Err(reason) = copy(entry.content).await {
            return ChooseResult::Failed { reason };
        }
        if let Some(reason) = paste::blocked_reason(target) {
            let _ = paste::restore_focus(app, target).await;
            return ChooseResult::CopiedOnly { reason };
        }
        if let Err(e) = paste::restore_focus(app, target).await {
            return ChooseResult::CopiedOnly {
                reason: format!("{e}, so nothing was typed. The clip is on the clipboard."),
            };
        }
        let held = match paste::wait_for_modifiers_released().await {
            WaitOutcome::TimedOut => {
                tracing::debug!("picker: modifiers still held after the timeout, pasting anyway");
                true
            }
            WaitOutcome::Released | WaitOutcome::Unknown => false,
        };
        tokio::time::sleep(paste::PASTE_SETTLE_DELAY).await;
        match paste::send_paste(app, held).await {
            Ok(()) => ChooseResult::Pasted,
            Err(reason) => ChooseResult::CopiedOnly { reason },
        }
    }
}

/// A short name for logs. Never includes clip text.
fn outcome_name(result: &ChooseResult) -> &'static str {
    match result {
        ChooseResult::Pasted => "paste sent",
        ChooseResult::CopiedOnly { .. } => "copied only",
        ChooseResult::PermissionRequired { .. } => "permission required",
        ChooseResult::Failed { .. } => "failed",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hotkey::HotkeyInfo;

    #[test]
    fn unregistered_status_always_has_a_reason() {
        let status = status_from(HotkeyInfo {
            wayland: false,
            registered: false,
            trigger: Some("Ctrl+Alt+V".into()),
            error: None,
        });
        assert!(!status.registered);
        assert!(status.reason.is_some());

        let failed = status_from(HotkeyInfo {
            wayland: false,
            registered: false,
            trigger: None,
            error: Some("taken".into()),
        });
        assert_eq!(failed.reason.as_deref(), Some("taken"));

        let live = status_from(HotkeyInfo {
            wayland: true,
            registered: true,
            trigger: Some("Ctrl+Alt+V".into()),
            error: None,
        });
        assert!(live.reason.is_none());
        assert!(live.wayland);
    }

    #[test]
    fn held_state_follows_the_native_key_state() {
        assert_eq!(held_state(Some(true)), HeldState::Held);
        assert_eq!(held_state(Some(false)), HeldState::Released);
        assert_eq!(held_state(None), HeldState::Unknown);
        assert_eq!(serde_json::to_string(&HeldState::Released).unwrap_or_default(), "\"released\"");
    }

    #[test]
    fn shortcut_presses_by_phase() {
        assert_eq!(press_action(Phase::Closed), PressAction::Open);
        assert_eq!(press_action(Phase::Opening), PressAction::Forward);
        assert_eq!(press_action(Phase::Open), PressAction::Forward);
        assert_eq!(press_action(Phase::Choosing), PressAction::Ignore);
    }

    #[test]
    fn forward_code_is_the_main_key_code() {
        assert_eq!(forward_code("Ctrl+Alt+V").as_deref(), Some("KeyV"));
        assert_eq!(forward_code("Super+Shift+Space").as_deref(), Some("Space"));
        assert_eq!(forward_code("Ctrl+Digit1").as_deref(), Some("Digit1"));
        assert_eq!(forward_code("nonsense+"), None);
    }

    #[test]
    fn shift_reverses_unless_the_shortcut_uses_shift() {
        assert!(shift_reverses("Ctrl+Alt+V"));
        assert!(!shift_reverses("Ctrl+Shift+V"));
        assert!(!shift_reverses("Super+Shift+Space"));
    }

    #[test]
    fn indexes_outside_the_snapshot_are_refused() {
        let entries = vec![
            SnapshotEntry { id: 9, content: "a".into() },
            SnapshotEntry { id: 4, content: "b".into() },
        ];
        assert_eq!(resolve(&entries, 1).map(|e| e.id), Some(4));
        assert!(resolve(&entries, 2).is_none());
        assert!(resolve(&[], 0).is_none());
    }

    #[test]
    fn choose_result_serializes_with_an_outcome_tag() {
        let json = |r: &ChooseResult| serde_json::to_string(r).unwrap_or_default();
        assert_eq!(json(&ChooseResult::Pasted), r#"{"outcome":"pasted"}"#);
        assert_eq!(
            json(&ChooseResult::CopiedOnly { reason: "r".into() }),
            r#"{"outcome":"copied_only","reason":"r"}"#
        );
        assert_eq!(
            json(&ChooseResult::Failed { reason: "f".into() }),
            r#"{"outcome":"failed","reason":"f"}"#
        );
        assert_eq!(
            json(&ChooseResult::PermissionRequired { reason: "p".into() }),
            r#"{"outcome":"permission_required","reason":"p"}"#
        );
    }

    #[test]
    fn logs_say_paste_sent_never_pasted() {
        assert_eq!(outcome_name(&ChooseResult::Pasted), "paste sent");
        assert_eq!(outcome_name(&ChooseResult::CopiedOnly { reason: "x".into() }), "copied only");
    }
}
