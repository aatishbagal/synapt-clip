//! Select a desktop portal on Wayland and the native shortcut plugin elsewhere.

use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

/// Default shortcut used before a preference has been saved.
pub const DEFAULT_HOTKEY: &str = "Super+Shift+V";

/// Shortcut state shown in Settings, including the desktop's actual binding.
#[derive(Serialize)]
pub struct HotkeyInfo {
    /// Whether shortcuts are managed by the Wayland desktop.
    pub wayland: bool,
    /// Whether a live binding has been granted.
    pub registered: bool,
    /// The actual trigger description, when available.
    pub trigger: Option<String>,
    /// A registration or session error suitable for display.
    pub error: Option<String>,
}

/// Which global shortcut a binding belongs to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HotkeySlot {
    /// Opens the main panel.
    Panel,
    /// Opens the paste picker.
    Picker,
}

impl HotkeySlot {
    const ALL: [HotkeySlot; 2] = [HotkeySlot::Panel, HotkeySlot::Picker];

    fn index(self) -> usize {
        match self {
            HotkeySlot::Panel => 0,
            HotkeySlot::Picker => 1,
        }
    }

    /// How the slot is named in messages a user reads.
    fn display_name(self) -> &'static str {
        match self {
            HotkeySlot::Panel => "the SynaptClip panel",
            HotkeySlot::Picker => "Quick Paste",
        }
    }

    fn label(self) -> &'static str {
        match self {
            HotkeySlot::Panel => "panel",
            HotkeySlot::Picker => "paste picker",
        }
    }
}

/// What is known about one slot's binding.
#[derive(Debug, Clone, Default)]
struct SlotState {
    /// The shortcut this slot should have; restored after a pause.
    desired: Option<String>,
    /// The shortcut currently registered with the OS.
    registered: Option<String>,
    /// The latest registration failure.
    error: Option<String>,
}

fn slots() -> &'static Mutex<[SlotState; 2]> {
    static SLOTS: OnceLock<Mutex<[SlotState; 2]>> = OnceLock::new();
    SLOTS.get_or_init(|| Mutex::new([SlotState::default(), SlotState::default()]))
}

fn slot_state(slot: HotkeySlot) -> SlotState {
    slots().lock().unwrap_or_else(|p| p.into_inner())[slot.index()].clone()
}

fn update_slot(slot: HotkeySlot, f: impl FnOnce(&mut SlotState)) {
    let mut guard = slots().lock().unwrap_or_else(|p| p.into_inner());
    f(&mut guard[slot.index()]);
}

/// Set while the recorder has released every shortcut.
static PAUSED: AtomicBool = AtomicBool::new(false);

/// Why a new paste picker shortcut was refused.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum HotkeyErrorKind {
    /// Empty, unparseable or without a modifier.
    Invalid,
    /// The same combination as the other SynaptClip shortcut.
    Conflict,
    /// The OS or desktop refused the binding.
    RegistrationFailed,
}

/// A typed error returned to the frontend by the shortcut commands.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct HotkeyError {
    /// What went wrong.
    pub kind: HotkeyErrorKind,
    /// A sentence suitable for display.
    pub message: String,
}

impl HotkeyError {
    /// Build an error of `kind` with a display message.
    pub fn new(kind: HotkeyErrorKind, message: impl Into<String>) -> Self {
        Self { kind, message: message.into() }
    }
}

fn parse_shortcut(value: &str) -> Option<Shortcut> {
    value.trim().parse::<Shortcut>().ok()
}

/// Whether two stored shortcuts name the same key combination, so spellings
/// such as Cmd and Super compare equal. Unparseable values never match.
pub fn shortcuts_equal(a: &str, b: &str) -> bool {
    match (parse_shortcut(a), parse_shortcut(b)) {
        (Some(a), Some(b)) => a == b,
        _ => false,
    }
}

/// Check a requested paste picker shortcut against the panel shortcut and
/// return it trimmed. It must parse, hold at least one modifier and differ from
/// the panel shortcut.
pub fn validate_picker_hotkey(candidate: &str, panel: &str) -> Result<String, HotkeyError> {
    let trimmed = candidate.trim();
    if trimmed.is_empty() {
        return Err(HotkeyError::new(HotkeyErrorKind::Invalid, "The shortcut cannot be empty"));
    }
    let shortcut = trimmed
        .parse::<Shortcut>()
        .map_err(|e| HotkeyError::new(HotkeyErrorKind::Invalid, format!("Invalid shortcut: {e}")))?;
    if shortcut.mods.is_empty() {
        return Err(HotkeyError::new(
            HotkeyErrorKind::Invalid,
            "The shortcut must include at least one modifier key",
        ));
    }
    if parse_shortcut(panel).is_some_and(|p| p == shortcut) {
        return Err(HotkeyError::new(
            HotkeyErrorKind::Conflict,
            "This shortcut already opens the SynaptClip panel",
        ));
    }
    Ok(trimmed.to_string())
}

#[cfg(target_os = "linux")]
fn portal(slot: HotkeySlot) -> &'static synapt_core::portal_hotkey::PortalHotkey {
    use synapt_core::portal_hotkey::PortalHotkey;
    static PANEL: OnceLock<PortalHotkey> = OnceLock::new();
    static PICKER: OnceLock<PortalHotkey> = OnceLock::new();
    match slot {
        HotkeySlot::Panel => PANEL.get_or_init(Default::default),
        HotkeySlot::Picker => PICKER.get_or_init(|| PortalHotkey::with_action(PICKER_PORTAL_ACTION)),
    }
}

/// Portal action id of the paste picker shortcut.
#[cfg(target_os = "linux")]
const PICKER_PORTAL_ACTION: &str = "open-paste-picker";

/// Detect Wayland independently of the presence of an XWayland DISPLAY.
pub fn uses_portal() -> bool {
    #[cfg(target_os = "linux")]
    return synapt_core::portal_hotkey::is_wayland_session(
        std::env::var("XDG_SESSION_TYPE").ok().as_deref(),
        std::env::var("WAYLAND_DISPLAY").ok().as_deref(),
    );
    #[cfg(not(target_os = "linux"))]
    false
}

fn activate(app: &AppHandle, token: Option<String>, timestamp: u32) {
    let handle = app.clone();
    if let Err(error) = app.run_on_main_thread(move || {
        if let Some(window) = handle.get_webview_window("main") {
            crate::entrance::note_show();
            crate::window_placement::position_before_show(&window);
            #[cfg(target_os = "linux")]
            if uses_portal() {
                use gtk::prelude::*;
                if let Ok(gtk_window) = window.gtk_window() {
                    if let Some(token) = token.as_deref() {
                        gtk_window.set_startup_id(token);
                    }
                    gtk_window.present_with_time(timestamp);
                    return;
                }
            }
            #[cfg(not(target_os = "linux"))]
            let _ = (token, timestamp);
            let _ = window.show();
            let _ = window.set_focus();
        }
    }) {
        tracing::warn!("hotkey: could not present window: {error}");
    }
}

fn dispatch(app: &AppHandle, slot: HotkeySlot, token: Option<String>, timestamp: u32) {
    match slot {
        HotkeySlot::Panel => activate(app, token, timestamp),
        HotkeySlot::Picker => match crate::practice::route(app) {
            crate::practice::Route::Practice(owner) => crate::practice::forward(app, &owner),
            crate::practice::Route::QuickPaste => crate::picker::on_hotkey(app, token, timestamp),
        },
    }
}

/// Register the saved panel shortcut through the backend appropriate to this session.
pub async fn register_hotkey(app: &AppHandle, hotkey: &str) -> Result<(), String> {
    register_slot(app, HotkeySlot::Panel, hotkey).await
}

/// Register the paste picker shortcut through the backend appropriate to this session.
pub async fn register_picker_hotkey(app: &AppHandle, hotkey: &str) -> Result<(), String> {
    register_slot(app, HotkeySlot::Picker, hotkey).await
}

/// Remember the shortcut a slot should have, even if registering it fails, so
/// a later pause and resume cycle tries it again.
pub fn set_desired(slot: HotkeySlot, hotkey: &str) {
    update_slot(slot, |s| s.desired = Some(hotkey.trim().to_string()));
}

async fn register_slot(app: &AppHandle, slot: HotkeySlot, hotkey: &str) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    if uses_portal() {
        let handle = app.clone();
        let description = match slot {
            HotkeySlot::Panel => "Open SynaptClip",
            HotkeySlot::Picker => "Open SynaptClip Quick Paste",
        };
        let result = portal(slot)
            .register(&app.config().identifier, description, hotkey, move |event| {
                dispatch(&handle, slot, event.token, event.timestamp);
            })
            .await;
        if result.is_ok() {
            tracing::info!(
                "hotkey: Wayland portal binding for the {} active: {:?}",
                slot.label(),
                portal(slot).status().trigger
            );
        }
        return result;
    }
    let result = register_native(app, slot, hotkey);
    update_slot(slot, |s| s.error = result.as_ref().err().cloned());
    let was_paused = result.is_ok() && PAUSED.swap(false, Ordering::SeqCst);
    let snapshot = slots().lock().unwrap_or_else(|p| p.into_inner()).clone();
    // A recorder saved this slot while everything was paused; put the other
    // shortcuts back so recording one never drops another.
    for other in slots_to_restore(&snapshot, slot, was_paused) {
        restore_slot(app, other);
    }
    result
}

/// The slots to re-register after `saved` was registered. Only a save that
/// ends a pause restores anything, and only slots that have a desired shortcut
/// and are not live.
fn slots_to_restore(states: &[SlotState; 2], saved: HotkeySlot, was_paused: bool) -> Vec<HotkeySlot> {
    if !was_paused {
        return Vec::new();
    }
    HotkeySlot::ALL
        .into_iter()
        .filter(|s| *s != saved)
        .filter(|s| {
            let state = &states[s.index()];
            state.desired.is_some() && state.registered.is_none()
        })
        .collect()
}

/// Forget every live binding, as `unregister_all` does at the OS.
fn clear_registered(states: &mut [SlotState; 2]) {
    for state in states.iter_mut() {
        state.registered = None;
    }
}

/// Re-register a slot's desired shortcut if it is not live.
fn restore_slot(app: &AppHandle, slot: HotkeySlot) {
    let state = slot_state(slot);
    let Some(desired) = state.desired else { return };
    if state.registered.is_some() {
        return;
    }
    let result = register_native(app, slot, &desired);
    if let Err(error) = &result {
        tracing::warn!("hotkey: could not restore the {} shortcut: {error}", slot.label());
    }
    update_slot(slot, |s| s.error = result.err());
}

fn register_native(app: &AppHandle, slot: HotkeySlot, hotkey: &str) -> Result<(), String> {
    let trimmed = hotkey.trim();
    if trimmed.is_empty() {
        return Err("The shortcut cannot be empty".into());
    }
    // Validate before touching the current binding.
    let shortcut: Shortcut = trimmed
        .parse()
        .map_err(|e| format!("Invalid shortcut: {e}"))?;
    let previous = slot_state(slot).registered.as_deref().and_then(parse_shortcut);
    for other in HotkeySlot::ALL.into_iter().filter(|o| *o != slot) {
        let taken = slot_state(other).registered.as_deref().and_then(parse_shortcut);
        if taken == Some(shortcut) {
            return Err(format!("This shortcut is already used by {}", other.display_name()));
        }
    }
    let manager = app.global_shortcut();
    if previous == Some(shortcut) && manager.is_registered(shortcut) {
        update_slot(slot, |s| {
            s.registered = Some(trimmed.to_string());
            s.desired = Some(trimmed.to_string());
        });
        return Ok(());
    }
    // Register the new binding before releasing the old one, so a refusal
    // leaves the previous shortcut working.
    manager
        .on_shortcut(shortcut, move |app, _, event| {
            if event.state == ShortcutState::Pressed {
                dispatch(app, slot, None, 0);
            }
        })
        .map_err(|e| format!("Could not register shortcut: {e}"))?;
    if let Some(old) = previous.filter(|old| *old != shortcut) {
        if let Err(e) = manager.unregister(old) {
            tracing::warn!("hotkey: could not release the old {} shortcut: {e}", slot.label());
        }
    }
    update_slot(slot, |s| {
        s.registered = Some(trimmed.to_string());
        s.desired = Some(trimmed.to_string());
    });
    tracing::info!("hotkey: native {} binding active: {trimmed}", slot.label());
    Ok(())
}

/// Release every native shortcut while the key recorder is active. Pair with
/// [`resume_all`]; saving a recorded shortcut also ends the pause.
pub fn unregister_hotkey(app: &AppHandle) -> Result<(), String> {
    if uses_portal() {
        return Err("Use desktop shortcut settings to change the Wayland binding".into());
    }
    app.global_shortcut()
        .unregister_all()
        .map_err(|e| e.to_string())?;
    clear_registered(&mut slots().lock().unwrap_or_else(|p| p.into_inner()));
    PAUSED.store(true, Ordering::SeqCst);
    Ok(())
}

/// Register both shortcuts again after the recorder closes. The panel result is
/// returned; a picker failure is logged and shown by its status.
pub async fn resume_all(app: &AppHandle, panel: &str, picker: &str) -> Result<(), String> {
    PAUSED.store(false, Ordering::SeqCst);
    let panel_result = register_slot(app, HotkeySlot::Panel, panel).await;
    set_desired(HotkeySlot::Picker, picker);
    if let Err(error) = register_slot(app, HotkeySlot::Picker, picker).await {
        tracing::warn!("hotkey: paste picker registration failed: {error}");
    }
    panel_result
}

/// Return the state of a slot without opening a consent dialog.
pub fn slot_info(app: &AppHandle, slot: HotkeySlot) -> HotkeyInfo {
    #[cfg(target_os = "linux")]
    if uses_portal() {
        let state = portal(slot).status();
        return HotkeyInfo {
            wayland: true,
            registered: state.registered,
            trigger: state.trigger,
            error: state.error,
        };
    }
    let state = slot_state(slot);
    let registered = state
        .registered
        .as_deref()
        .is_some_and(|key| app.global_shortcut().is_registered(key));
    HotkeyInfo {
        wayland: false,
        registered,
        trigger: state.registered.or(state.desired),
        error: state.error,
    }
}

/// Return the state of the panel shortcut without opening a consent dialog.
pub fn info(app: &AppHandle) -> HotkeyInfo {
    slot_info(app, HotkeySlot::Panel)
}

/// Report whether the active backend has a live panel shortcut binding.
pub fn is_hotkey_registered(app: &AppHandle) -> bool {
    info(app).registered
}

/// Open the compositor's editor or retry registration after a portal failure.
pub async fn configure(app: &AppHandle, hotkey: &str) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    if uses_portal() {
        if !portal(HotkeySlot::Panel).status().registered {
            register_hotkey(app, hotkey).await?;
        }
        return portal(HotkeySlot::Panel).configure().await;
    }
    let _ = (app, hotkey);
    Err("Desktop shortcut settings are only used on Wayland".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::str::FromStr;

    #[test]
    fn picker_hotkey_needs_a_modifier() {
        let err = validate_picker_hotkey("V", "Super+Shift+V").err();
        assert_eq!(err.map(|e| e.kind), Some(HotkeyErrorKind::Invalid));
        let err = validate_picker_hotkey("  ", "Super+Shift+V").err();
        assert_eq!(err.map(|e| e.kind), Some(HotkeyErrorKind::Invalid));
        let err = validate_picker_hotkey("Ctrl+Nope", "Super+Shift+V").err();
        assert_eq!(err.map(|e| e.kind), Some(HotkeyErrorKind::Invalid));
    }

    #[test]
    fn picker_hotkey_conflicts_with_the_panel_in_any_spelling() {
        for panel in ["Super+Shift+V", "Cmd+Shift+V", "super+shift+v", " Shift+Super+V "] {
            let err = validate_picker_hotkey("Super+Shift+V", panel).err();
            assert_eq!(err.map(|e| e.kind), Some(HotkeyErrorKind::Conflict), "panel {panel}");
        }
    }

    #[test]
    fn valid_picker_hotkey_is_trimmed() {
        assert_eq!(
            validate_picker_hotkey(" Ctrl+Alt+V ", "Super+Shift+V").ok().as_deref(),
            Some("Ctrl+Alt+V")
        );
        // An unreadable panel value cannot conflict.
        assert!(validate_picker_hotkey("Ctrl+Alt+V", "").is_ok());
    }

    #[test]
    fn shortcut_equality_ignores_spelling() {
        assert!(shortcuts_equal("Ctrl+Alt+V", "alt+ctrl+v"));
        assert!(shortcuts_equal("Cmd+V", "Super+V"));
        assert!(!shortcuts_equal("Ctrl+Alt+V", "Ctrl+Shift+V"));
        assert!(!shortcuts_equal("", ""));
        assert!(!shortcuts_equal("Bad+Key", "Bad+Key"));
    }

    #[test]
    fn error_kinds_serialize_in_snake_case() {
        let json = serde_json::to_string(&HotkeyError::new(
            HotkeyErrorKind::RegistrationFailed,
            "x",
        ))
        .unwrap_or_default();
        assert_eq!(json, r#"{"kind":"registration_failed","message":"x"}"#);
    }

    fn live(hotkey: &str) -> SlotState {
        SlotState {
            desired: Some(hotkey.into()),
            registered: Some(hotkey.into()),
            error: None,
        }
    }

    #[test]
    fn pause_then_saving_the_panel_restores_the_picker() {
        let mut states = [live("Super+Shift+V"), live("Ctrl+Alt+V")];
        clear_registered(&mut states);
        assert!(states.iter().all(|s| s.registered.is_none()));
        assert!(states.iter().all(|s| s.desired.is_some()), "pause keeps desired values");
        // The recorder registers the new panel shortcut.
        states[HotkeySlot::Panel.index()] = live("Super+Shift+B");
        assert_eq!(
            slots_to_restore(&states, HotkeySlot::Panel, true),
            vec![HotkeySlot::Picker]
        );
    }

    #[test]
    fn pause_then_saving_the_picker_restores_the_panel() {
        let mut states = [live("Super+Shift+V"), live("Ctrl+Alt+V")];
        clear_registered(&mut states);
        states[HotkeySlot::Picker.index()] = live("Ctrl+Alt+B");
        assert_eq!(
            slots_to_restore(&states, HotkeySlot::Picker, true),
            vec![HotkeySlot::Panel]
        );
    }

    #[test]
    fn nothing_is_restored_outside_a_pause_or_without_a_desired_value() {
        let states = [live("Super+Shift+V"), SlotState::default()];
        assert!(slots_to_restore(&states, HotkeySlot::Panel, false).is_empty());
        assert!(slots_to_restore(&states, HotkeySlot::Panel, true).is_empty());
        let both_live = [live("Super+Shift+V"), live("Ctrl+Alt+V")];
        assert!(slots_to_restore(&both_live, HotkeySlot::Panel, true).is_empty());
    }

    #[test]
    fn slot_state_tracks_desired_values() {
        set_desired(HotkeySlot::Picker, " Ctrl+Alt+V ");
        assert_eq!(slot_state(HotkeySlot::Picker).desired.as_deref(), Some("Ctrl+Alt+V"));
        assert_eq!(HotkeySlot::ALL.len(), 2);
        assert_ne!(HotkeySlot::Panel.index(), HotkeySlot::Picker.index());
    }

    /// The recorder emits KeyboardEvent.code derived names. Every shape it can
    /// produce has to survive the plugin's parser.
    #[test]
    fn recorder_output_parses() {
        for combo in [
            "Super+Shift+V",
            "Ctrl+Alt+Shift+Super+V",
            "Super+Space",
            "Alt+1",
            "Ctrl+Up",
            "Super+Escape",
            "Ctrl+Alt+F12",
            "Super+BracketLeft",
            "Ctrl+Numpad0",
        ] {
            assert!(
                Shortcut::from_str(combo).is_ok(),
                "recorder produced an unparseable combination: {combo}"
            );
        }
    }

    /// Modifier spellings the recorder and stored settings may use are all
    /// accepted, so existing saved hotkeys keep working.
    #[test]
    fn modifier_aliases_are_equivalent() {
        for combo in ["Super+V", "super+v", "Cmd+V", "Command+V"] {
            assert!(Shortcut::from_str(combo).is_ok(), "rejected: {combo}");
        }
    }

    /// Regression guard: reading event.key instead of event.code on macOS turned
    /// Option+V into the composed character the OS cannot register.
    #[test]
    fn composed_macos_character_is_rejected() {
        assert!(Shortcut::from_str("Alt+\u{221a}").is_err());
    }
}
