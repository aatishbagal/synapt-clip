//! Giving focus back to the app the user was typing in and sending it a paste
//! keystroke.
//!
//! The pure parts (which platform can paste, the paste or copy-only decision,
//! waiting for held modifier keys) are here and unit tested. The native calls
//! live in one file per platform behind cfg guards. Success of a paste cannot
//! be verified, so logs say "paste sent", never "pasted".

use std::time::Duration;

use serde::Serialize;

#[cfg(target_os = "macos")]
pub mod macos;
#[cfg(target_os = "windows")]
mod windows;
#[cfg(target_os = "linux")]
mod x11;

/// Pause between restoring focus and sending the keystroke, so the clipboard
/// write has settled and the target window has become key. Chosen by testing
/// on macOS as the smallest value that pasted reliably.
pub const PASTE_SETTLE_DELAY: Duration = Duration::from_millis(50);

/// Longest wait for the user to let go of the shortcut's modifier keys.
pub const MODIFIER_RELEASE_TIMEOUT: Duration = Duration::from_millis(1000);

/// How often the modifier keys are checked while waiting.
pub const MODIFIER_POLL_INTERVAL: Duration = Duration::from_millis(10);

/// Longest wait for the previous app to report that it is frontmost again.
pub const FOCUS_RESTORE_TIMEOUT: Duration = Duration::from_millis(500);

/// How often the frontmost app is checked while restoring focus.
pub const FOCUS_POLL_INTERVAL: Duration = Duration::from_millis(20);

/// The windowing system this build is running under.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Platform {
    /// macOS.
    MacOs,
    /// Windows.
    Windows,
    /// Linux on an X11 session.
    LinuxX11,
    /// Linux on a native Wayland session.
    LinuxWayland,
    /// Anything else.
    Unsupported,
}

/// The platform of the running session.
pub fn current_platform() -> Platform {
    if cfg!(target_os = "macos") {
        Platform::MacOs
    } else if cfg!(target_os = "windows") {
        Platform::Windows
    } else if cfg!(target_os = "linux") {
        if crate::hotkey::uses_portal() {
            Platform::LinuxWayland
        } else {
            Platform::LinuxX11
        }
    } else {
        Platform::Unsupported
    }
}

/// Reason shown when the desktop forbids typing into other apps.
pub const WAYLAND_REASON: &str =
    "This desktop does not let apps type into other apps. The clip is on the clipboard.";
/// Reason shown when automatic paste is turned off.
pub const AUTO_PASTE_OFF_REASON: &str = "Automatic paste is off. The clip is on the clipboard.";
/// Reason shown when macOS Accessibility permission is missing.
pub const PERMISSION_REASON: &str =
    "SynaptClip needs Accessibility permission to paste for you. The clip is on the clipboard.";
/// Reason shown when there was no other app to paste into.
pub const NO_TARGET_REASON: &str =
    "There was no other app to paste into. The clip is on the clipboard.";

/// What to do after the clip is on the clipboard.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PasteDecision {
    /// Restore focus and send the paste keystroke.
    Send,
    /// Leave the clip on the clipboard only.
    CopyOnly(String),
    /// Leave the clip on the clipboard; the user can grant permission.
    NeedsPermission,
}

/// Decide between pasting and copying only.
pub fn decide(
    platform: Platform,
    auto_paste: bool,
    permission_granted: bool,
    has_target: bool,
) -> PasteDecision {
    if !auto_paste {
        return PasteDecision::CopyOnly(AUTO_PASTE_OFF_REASON.into());
    }
    match platform {
        Platform::LinuxWayland => return PasteDecision::CopyOnly(WAYLAND_REASON.into()),
        Platform::Unsupported => {
            return PasteDecision::CopyOnly(
                "Automatic paste is not supported here. The clip is on the clipboard.".into(),
            )
        }
        Platform::MacOs if !permission_granted => return PasteDecision::NeedsPermission,
        _ => {}
    }
    if !has_target {
        return PasteDecision::CopyOnly(NO_TARGET_REASON.into());
    }
    PasteDecision::Send
}

/// Whether this session can send a paste, for the Settings screen and picker.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PasteSupport {
    /// Whether a paste keystroke can be sent now.
    pub can_paste: bool,
    /// Whether the OS asks the user for a permission first.
    pub needs_permission: bool,
    /// Whether that permission is granted (true where none is needed).
    pub permission_granted: bool,
    /// Why pasting is not possible, when it is not.
    pub reason: Option<String>,
}

/// Support in this session. Never shows a system prompt.
pub fn support() -> PasteSupport {
    match current_platform() {
        Platform::MacOs => {
            #[cfg(target_os = "macos")]
            let granted = macos::is_trusted();
            #[cfg(not(target_os = "macos"))]
            let granted = false;
            PasteSupport {
                can_paste: granted,
                needs_permission: true,
                permission_granted: granted,
                reason: (!granted).then(|| PERMISSION_REASON.to_string()),
            }
        }
        Platform::Windows => PasteSupport {
            can_paste: true,
            needs_permission: false,
            permission_granted: true,
            reason: None,
        },
        Platform::LinuxX11 => {
            #[cfg(target_os = "linux")]
            let missing = x11::missing_support();
            #[cfg(not(target_os = "linux"))]
            let missing: Option<String> = None;
            PasteSupport {
                can_paste: missing.is_none(),
                needs_permission: false,
                permission_granted: true,
                reason: missing,
            }
        }
        Platform::LinuxWayland => PasteSupport {
            can_paste: false,
            needs_permission: false,
            permission_granted: true,
            reason: Some(WAYLAND_REASON.to_string()),
        },
        Platform::Unsupported => PasteSupport {
            can_paste: false,
            needs_permission: false,
            permission_granted: true,
            reason: Some("Automatic paste is not supported here".to_string()),
        },
    }
}

/// Show the system permission prompt, only when the user asks for it. Returns
/// the support afterwards; on macOS the grant usually lands after the user
/// acts in System Settings, so it may still read as not granted.
pub fn request_permission() -> PasteSupport {
    #[cfg(target_os = "macos")]
    macos::prompt_for_trust();
    support()
}

/// The app or window that had focus before the picker opened.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FocusTarget {
    /// macOS process id, Windows HWND, or X11 window id.
    raw: i64,
}

/// Remember the frontmost app or window, unless it is SynaptClip itself.
/// Call before the picker is shown, on the main thread.
pub fn remember_focus() -> Option<FocusTarget> {
    #[cfg(target_os = "macos")]
    {
        macos::frontmost_pid().map(|pid| FocusTarget { raw: i64::from(pid) })
    }
    #[cfg(target_os = "windows")]
    {
        windows::foreground_window().map(|raw| FocusTarget { raw })
    }
    #[cfg(target_os = "linux")]
    {
        if crate::hotkey::uses_portal() {
            None
        } else {
            x11::active_window().map(|w| FocusTarget { raw: i64::from(w) })
        }
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        None
    }
}

/// Give focus back to `target` and wait until it has it.
pub async fn restore_focus(app: &tauri::AppHandle, target: FocusTarget) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        macos::restore(app, target.raw).await
    }
    #[cfg(target_os = "windows")]
    {
        let _ = app;
        let raw = target.raw;
        tokio::task::spawn_blocking(move || windows::restore(raw))
            .await
            .map_err(|e| format!("focus worker: {e}"))?
    }
    #[cfg(target_os = "linux")]
    {
        let _ = app;
        let raw = target.raw;
        tokio::task::spawn_blocking(move || x11::restore(raw))
            .await
            .map_err(|e| format!("focus worker: {e}"))?
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        let _ = (app, target);
        Err("Focus cannot be restored here".to_string())
    }
}

/// A reason the keystroke would not reach `target`, when that can be known
/// before sending (an elevated window on Windows).
pub fn blocked_reason(target: FocusTarget) -> Option<String> {
    #[cfg(target_os = "windows")]
    {
        windows::blocked_reason(target.raw)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = target;
        None
    }
}

/// Whether any of Ctrl, Alt or Option, Shift, or Command or Super is held
/// right now. None when the session cannot tell (Wayland).
pub fn modifiers_held() -> Option<bool> {
    #[cfg(target_os = "macos")]
    {
        Some(macos::modifiers_held())
    }
    #[cfg(target_os = "windows")]
    {
        Some(windows::modifiers_held())
    }
    #[cfg(target_os = "linux")]
    {
        if crate::hotkey::uses_portal() {
            None
        } else {
            x11::modifiers_held()
        }
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        None
    }
}

/// Send the platform's paste keystroke (Command+V or Ctrl+V) to the focused
/// window. `modifiers_still_held` asks for synthetic releases first where the
/// platform needs them. Ok means the keystroke was sent, not that it pasted.
pub async fn send_paste(app: &tauri::AppHandle, modifiers_still_held: bool) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        // The event carries exactly the Command flag, so held keys do not leak in.
        let _ = modifiers_still_held;
        macos::send_paste(app).await
    }
    #[cfg(target_os = "windows")]
    {
        let _ = app;
        tokio::task::spawn_blocking(move || windows::send_paste(modifiers_still_held))
            .await
            .map_err(|e| format!("paste worker: {e}"))?
    }
    #[cfg(target_os = "linux")]
    {
        let _ = (app, modifiers_still_held);
        tokio::task::spawn_blocking(x11::send_paste)
            .await
            .map_err(|e| format!("paste worker: {e}"))?
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        let _ = (app, modifiers_still_held);
        Err("Automatic paste is not supported here".to_string())
    }
}

/// Keep the picker window out of the taskbar and the Alt+Tab switcher.
#[cfg(target_os = "windows")]
pub fn hide_from_task_switcher(window: &tauri::WebviewWindow) {
    windows::hide_from_task_switcher(window);
}

/// How waiting for the modifier keys ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WaitOutcome {
    /// Every modifier was up.
    Released,
    /// Still held when the timeout ran out.
    TimedOut,
    /// The session cannot read the key state.
    Unknown,
}

/// Poll `held` until it reports no modifier down or `timeout` passes. `elapsed`
/// and `sleep` are injected so tests can use a fake clock.
pub fn wait_for_release(
    mut held: impl FnMut() -> Option<bool>,
    timeout: Duration,
    poll: Duration,
    mut elapsed: impl FnMut() -> Duration,
    mut sleep: impl FnMut(Duration),
) -> WaitOutcome {
    loop {
        match held() {
            None => return WaitOutcome::Unknown,
            Some(false) => return WaitOutcome::Released,
            Some(true) if elapsed() >= timeout => return WaitOutcome::TimedOut,
            Some(true) => sleep(poll),
        }
    }
}

/// Wait on a blocking worker for the physical modifiers to be released.
pub async fn wait_for_modifiers_released() -> WaitOutcome {
    tokio::task::spawn_blocking(|| {
        let start = std::time::Instant::now();
        wait_for_release(
            modifiers_held,
            MODIFIER_RELEASE_TIMEOUT,
            MODIFIER_POLL_INTERVAL,
            || start.elapsed(),
            std::thread::sleep,
        )
    })
    .await
    .unwrap_or(WaitOutcome::Unknown)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    #[test]
    fn auto_paste_off_always_copies_only() {
        for platform in [
            Platform::MacOs,
            Platform::Windows,
            Platform::LinuxX11,
            Platform::LinuxWayland,
            Platform::Unsupported,
        ] {
            assert_eq!(
                decide(platform, false, true, true),
                PasteDecision::CopyOnly(AUTO_PASTE_OFF_REASON.into()),
                "{platform:?}"
            );
        }
    }

    #[test]
    fn wayland_never_pastes() {
        assert_eq!(
            decide(Platform::LinuxWayland, true, true, true),
            PasteDecision::CopyOnly(WAYLAND_REASON.into())
        );
        assert!(matches!(decide(Platform::Unsupported, true, true, true), PasteDecision::CopyOnly(_)));
    }

    #[test]
    fn macos_needs_permission() {
        assert_eq!(decide(Platform::MacOs, true, false, true), PasteDecision::NeedsPermission);
        assert_eq!(decide(Platform::MacOs, true, true, true), PasteDecision::Send);
        // Permission is reported before the missing target.
        assert_eq!(decide(Platform::MacOs, true, false, false), PasteDecision::NeedsPermission);
    }

    #[test]
    fn other_platforms_ignore_the_permission_flag() {
        assert_eq!(decide(Platform::Windows, true, false, true), PasteDecision::Send);
        assert_eq!(decide(Platform::LinuxX11, true, false, true), PasteDecision::Send);
    }

    #[test]
    fn no_target_copies_only() {
        for platform in [Platform::MacOs, Platform::Windows, Platform::LinuxX11] {
            assert_eq!(
                decide(platform, true, true, false),
                PasteDecision::CopyOnly(NO_TARGET_REASON.into())
            );
        }
    }

    /// A fake clock that advances only when the waiter sleeps.
    fn run_wait(states: &[Option<bool>]) -> (WaitOutcome, Duration) {
        let now = Cell::new(Duration::ZERO);
        let calls = Cell::new(0usize);
        let outcome = wait_for_release(
            || {
                let i = calls.get();
                calls.set(i + 1);
                states.get(i).copied().unwrap_or(Some(true))
            },
            Duration::from_millis(1000),
            Duration::from_millis(10),
            || now.get(),
            |d| now.set(now.get() + d),
        );
        (outcome, now.get())
    }

    #[test]
    fn released_immediately() {
        assert_eq!(run_wait(&[Some(false)]), (WaitOutcome::Released, Duration::ZERO));
    }

    #[test]
    fn released_after_a_few_polls() {
        let (outcome, waited) = run_wait(&[Some(true), Some(true), Some(true), Some(false)]);
        assert_eq!(outcome, WaitOutcome::Released);
        assert_eq!(waited, Duration::from_millis(30));
    }

    #[test]
    fn held_past_the_timeout() {
        let (outcome, waited) = run_wait(&[]);
        assert_eq!(outcome, WaitOutcome::TimedOut);
        assert_eq!(waited, Duration::from_millis(1000));
    }

    #[test]
    fn unknown_key_state_does_not_wait() {
        assert_eq!(run_wait(&[None]), (WaitOutcome::Unknown, Duration::ZERO));
        let (outcome, _) = run_wait(&[Some(true), None]);
        assert_eq!(outcome, WaitOutcome::Unknown);
    }

    #[test]
    fn support_serializes_for_the_frontend() {
        let json = serde_json::to_string(&PasteSupport {
            can_paste: false,
            needs_permission: true,
            permission_granted: false,
            reason: Some("r".into()),
        })
        .unwrap_or_default();
        assert_eq!(
            json,
            r#"{"can_paste":false,"needs_permission":true,"permission_granted":false,"reason":"r"}"#
        );
    }
}
