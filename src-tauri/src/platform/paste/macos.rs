//! macOS: frontmost app by process id, Accessibility trust, and Command+V
//! through CoreGraphics events. No crate beyond `objc`; the frameworks are
//! declared here directly.

// The `objc` crate's `msg_send!`/`class!` macros expand a `cfg(feature = "cargo-clippy")`
// check that clippy's stable check-cfg lint doesn't recognize; this is upstream, not ours.
#![allow(unexpected_cfgs)]

use std::ffi::c_void;
use std::time::Instant;

use objc::runtime::{Object, BOOL, NO};
use objc::{class, msg_send, sel, sel_impl};

use super::{FOCUS_POLL_INTERVAL, FOCUS_RESTORE_TIMEOUT};

type CFTypeRef = *const c_void;

/// Opaque C struct, used only for the address of a framework constant.
#[repr(C)]
struct Opaque {
    _private: [u8; 0],
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    static kCFBooleanTrue: CFTypeRef;
    static kCFTypeDictionaryKeyCallBacks: Opaque;
    static kCFTypeDictionaryValueCallBacks: Opaque;
    fn CFDictionaryCreate(
        allocator: CFTypeRef,
        keys: *const CFTypeRef,
        values: *const CFTypeRef,
        count: isize,
        key_callbacks: *const Opaque,
        value_callbacks: *const Opaque,
    ) -> CFTypeRef;
    fn CFRelease(cf: CFTypeRef);
    fn CFDataGetBytePtr(data: CFTypeRef) -> *const u8;
}

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    static kAXTrustedCheckOptionPrompt: CFTypeRef;
    fn AXIsProcessTrusted() -> u8;
    fn AXIsProcessTrustedWithOptions(options: CFTypeRef) -> u8;
}

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGEventSourceCreate(state: i32) -> CFTypeRef;
    fn CGEventCreateKeyboardEvent(source: CFTypeRef, keycode: u16, key_down: bool) -> CFTypeRef;
    fn CGEventSetFlags(event: CFTypeRef, flags: u64);
    fn CGEventPost(tap: u32, event: CFTypeRef);
    fn CGEventSourceFlagsState(state: i32) -> u64;
}

#[link(name = "Carbon", kind = "framework")]
extern "C" {
    static kTISPropertyUnicodeKeyLayoutData: CFTypeRef;
    fn IsSecureEventInputEnabled() -> u8;
    fn TISCopyCurrentKeyboardLayoutInputSource() -> CFTypeRef;
    fn TISGetInputSourceProperty(source: CFTypeRef, key: CFTypeRef) -> CFTypeRef;
    fn LMGetKbdType() -> u8;
    #[allow(clippy::too_many_arguments)]
    fn UCKeyTranslate(
        layout: *const c_void,
        key_code: u16,
        key_action: u16,
        modifier_key_state: u32,
        keyboard_type: u32,
        options: u32,
        dead_key_state: *mut u32,
        max_length: usize,
        actual_length: *mut usize,
        unicode: *mut u16,
    ) -> i32;
}

/// kCGEventSourceStateHIDSystemState: the physical keyboard.
const HID_SYSTEM_STATE: i32 = 1;
/// kCGEventSourceStatePrivate: events that do not mix in the physical state.
const PRIVATE_STATE: i32 = -1;
/// kCGHIDEventTap.
const HID_EVENT_TAP: u32 = 0;
/// kCGEventFlagMaskShift, Control, Alternate and Command.
const MODIFIER_MASK: u64 = 0x0002_0000 | 0x0004_0000 | 0x0008_0000 | 0x0010_0000;
/// kCGEventFlagMaskCommand.
const COMMAND_FLAG: u64 = 0x0010_0000;
/// kVK_ANSI_V, used when the layout lookup finds nothing.
const ANSI_V: u16 = 9;
/// kUCKeyActionDisplay.
const KEY_ACTION_DISPLAY: u16 = 3;
/// cmdKey >> 8, the Command bit in UCKeyTranslate's modifier state.
const UC_COMMAND: u32 = 1;
/// kUCKeyTranslateNoDeadKeysMask.
const NO_DEAD_KEYS: u32 = 1;
/// NSApplicationActivateIgnoringOtherApps; ignored but harmless on macOS 14+.
const ACTIVATE_IGNORING_OTHER_APPS: usize = 1 << 1;

/// System Settings, Privacy and Security, Accessibility.
pub const ACCESSIBILITY_SETTINGS_URL: &str =
    "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility";

/// Whether SynaptClip is trusted for Accessibility. Never prompts.
pub fn is_trusted() -> bool {
    unsafe { AXIsProcessTrusted() != 0 }
}

/// Ask macOS to show its Accessibility prompt for SynaptClip.
pub fn prompt_for_trust() {
    unsafe {
        let keys = [kAXTrustedCheckOptionPrompt];
        let values = [kCFBooleanTrue];
        let options = CFDictionaryCreate(
            std::ptr::null(),
            keys.as_ptr(),
            values.as_ptr(),
            1,
            &kCFTypeDictionaryKeyCallBacks,
            &kCFTypeDictionaryValueCallBacks,
        );
        if options.is_null() {
            tracing::warn!("paste: could not build the Accessibility prompt options");
            return;
        }
        let trusted = AXIsProcessTrustedWithOptions(options) != 0;
        CFRelease(options);
        tracing::info!("paste: Accessibility prompt requested (trusted now: {trusted})");
    }
}

/// Whether Shift, Control, Option or Command is physically held.
pub fn modifiers_held() -> bool {
    unsafe { CGEventSourceFlagsState(HID_SYSTEM_STATE) & MODIFIER_MASK != 0 }
}

/// Process id of the frontmost app, unless it is this process.
pub fn frontmost_pid() -> Option<i32> {
    let pid = frontmost_pid_any()?;
    (pid != std::process::id() as i32).then_some(pid)
}

fn frontmost_pid_any() -> Option<i32> {
    unsafe {
        let workspace: *mut Object = msg_send![class!(NSWorkspace), sharedWorkspace];
        if workspace.is_null() {
            return None;
        }
        let app: *mut Object = msg_send![workspace, frontmostApplication];
        if app.is_null() {
            return None;
        }
        let pid: i32 = msg_send![app, processIdentifier];
        (pid > 0).then_some(pid)
    }
}

/// Ask `pid` to become the active app. Must run on the main thread.
fn activate(pid: i32) -> Result<(), String> {
    unsafe {
        let target: *mut Object =
            msg_send![class!(NSRunningApplication), runningApplicationWithProcessIdentifier: pid];
        if target.is_null() {
            return Err("The previous app has quit".to_string());
        }
        let ns_app: *mut Object = msg_send![class!(NSApplication), sharedApplication];
        // macOS 14 and later only activate another app if the active one yields.
        let can_yield: BOOL = msg_send![ns_app, respondsToSelector: sel!(yieldActivationToApplication:)];
        if can_yield != NO {
            let _: () = msg_send![ns_app, yieldActivationToApplication: target];
        }
        let accepted: BOOL = msg_send![target, activateWithOptions: ACTIVATE_IGNORING_OTHER_APPS];
        if accepted == NO {
            return Err("macOS refused to switch back to the previous app".to_string());
        }
    }
    Ok(())
}

/// Run `f` on the main thread and wait for its result.
async fn on_main<T: Send + 'static>(
    app: &tauri::AppHandle,
    f: impl FnOnce() -> T + Send + 'static,
) -> Result<T, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        let _ = tx.send(f());
    })
    .map_err(|e| format!("main thread: {e}"))?;
    rx.await.map_err(|_| "main thread did not answer".to_string())
}

/// Activate the app with process id `raw` and wait until macOS reports it as
/// frontmost.
pub async fn restore(app: &tauri::AppHandle, raw: i64) -> Result<(), String> {
    let pid = i32::try_from(raw).map_err(|_| "invalid process id".to_string())?;
    on_main(app, move || activate(pid)).await??;
    let start = Instant::now();
    loop {
        if on_main(app, frontmost_pid_any).await? == Some(pid) {
            return Ok(());
        }
        if start.elapsed() >= FOCUS_RESTORE_TIMEOUT {
            return Err("The previous app did not come back to the front".to_string());
        }
        tokio::time::sleep(FOCUS_POLL_INTERVAL).await;
    }
}

/// The key code that types `v` with Command held in the current layout, or
/// kVK_ANSI_V. Text Input Sources must be read on the main thread.
fn command_v_keycode() -> u16 {
    unsafe {
        let source = TISCopyCurrentKeyboardLayoutInputSource();
        if source.is_null() {
            return ANSI_V;
        }
        let data = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData);
        let found = if data.is_null() {
            None
        } else {
            let layout = CFDataGetBytePtr(data) as *const c_void;
            let kbd_type = u32::from(LMGetKbdType());
            (0u16..128).find(|&code| {
                let mut dead = 0u32;
                let mut len = 0usize;
                let mut chars = [0u16; 4];
                let status = UCKeyTranslate(
                    layout,
                    code,
                    KEY_ACTION_DISPLAY,
                    UC_COMMAND,
                    kbd_type,
                    NO_DEAD_KEYS,
                    &mut dead,
                    chars.len(),
                    &mut len,
                    chars.as_mut_ptr(),
                );
                status == 0 && len == 1 && (chars[0] == u16::from(b'v') || chars[0] == u16::from(b'V'))
            })
        };
        CFRelease(source);
        found.unwrap_or(ANSI_V)
    }
}

/// Post Command+V. Checks Accessibility trust and secure input first.
pub async fn send_paste(app: &tauri::AppHandle) -> Result<(), String> {
    if !is_trusted() {
        return Err(super::PERMISSION_REASON.to_string());
    }
    if unsafe { IsSecureEventInputEnabled() } != 0 {
        return Err(
            "Secure input is on (a password field or Secure Keyboard Entry), so macOS blocks \
             typed input. The clip is on the clipboard."
                .to_string(),
        );
    }
    let keycode = on_main(app, command_v_keycode).await?;
    unsafe {
        let source = CGEventSourceCreate(PRIVATE_STATE);
        let down = CGEventCreateKeyboardEvent(source, keycode, true);
        let up = CGEventCreateKeyboardEvent(source, keycode, false);
        let result = if down.is_null() || up.is_null() {
            Err("Could not create the paste key events".to_string())
        } else {
            // Exactly Command, so a held Option or Control never leaks in.
            CGEventSetFlags(down, COMMAND_FLAG);
            CGEventSetFlags(up, COMMAND_FLAG);
            CGEventPost(HID_EVENT_TAP, down);
            CGEventPost(HID_EVENT_TAP, up);
            Ok(())
        };
        for event in [down, up, source] {
            if !event.is_null() {
                CFRelease(event);
            }
        }
        if result.is_ok() {
            tracing::debug!("paste: Command+V sent with key code {keycode}");
        }
        result
    }
}
