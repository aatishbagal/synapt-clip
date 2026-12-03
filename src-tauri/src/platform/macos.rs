/// Platform-specific setup hook for macOS.
///
/// Hides the app from the Dock (tray-only app) by setting the activation policy
/// to accessory. The system tray uses Tauri's built-in tray (NSStatusBar) and
/// does not depend on AppIndicator/libayatana.
// The `objc` crate's `msg_send!`/`class!` macros expand a `cfg(feature = "cargo-clippy")`
// check that clippy's stable check-cfg lint doesn't recognize; this is upstream, not ours.
#[allow(unexpected_cfgs)]
pub fn setup() {
    // NSApplicationActivationPolicyAccessory = 1 (no Dock icon).
    unsafe {
        use objc::runtime::Object;
        use objc::{class, msg_send, sel, sel_impl};
        let ns_app: *mut Object = msg_send![class!(NSApplication), sharedApplication];
        let _: () = msg_send![ns_app, setActivationPolicy: 1_isize];
    }
    tracing::info!("macOS: set activation policy to accessory (no dock icon)");
}
/// Show a native NSAlert asking the user to confirm quitting.
///
/// Returns true when the user chooses Quit. Must be called on the main thread,
/// since `runModal` drives a nested AppKit run loop.
// The `objc` crate's `msg_send!`/`class!` macros expand a `cfg(feature = "cargo-clippy")`
// check that clippy's stable check-cfg lint doesn't recognize; this is upstream, not ours.
#[allow(unexpected_cfgs)]
pub fn confirm_quit_dialog() -> bool {
    use objc::runtime::{Object, YES};
    use objc::{class, msg_send, sel, sel_impl};
    use std::ffi::CString;

    // Returned by runModal for the first button added to the alert.
    const NS_ALERT_FIRST_BUTTON_RETURN: i64 = 1000;
    // NSAlertStyleInformational.
    const NS_ALERT_STYLE_INFORMATIONAL: usize = 1;

    let strings = (
        CString::new("Quit SynaptClip?"),
        CString::new("Your clipboard history will be saved and available when you relaunch."),
        CString::new("Quit"),
        CString::new("Cancel"),
    );
    let (message, informative, quit, cancel) = match strings {
        (Ok(m), Ok(i), Ok(q), Ok(c)) => (m, i, q, c),
        _ => {
            tracing::warn!("macOS: could not build quit dialog text, quitting without confirmation");
            return true;
        }
    };

    unsafe {
        // SynaptClip runs as an accessory app with no Dock icon, so it is not the
        // active application. Without activating first the alert opens behind
        // whatever the user is currently looking at.
        let ns_app: *mut Object = msg_send![class!(NSApplication), sharedApplication];
        let _: () = msg_send![ns_app, activateIgnoringOtherApps: YES];

        let alert: *mut Object = msg_send![class!(NSAlert), alloc];
        let alert: *mut Object = msg_send![alert, init];
        let _: () = msg_send![alert, setAlertStyle: NS_ALERT_STYLE_INFORMATIONAL];
        let _: () = msg_send![alert, setMessageText: ns_string(&message)];
        let _: () = msg_send![alert, setInformativeText: ns_string(&informative)];
        // The first button added is the default, triggered by Return.
        let _: () = msg_send![alert, addButtonWithTitle: ns_string(&quit)];
        let _: () = msg_send![alert, addButtonWithTitle: ns_string(&cancel)];

        let response: i64 = msg_send![alert, runModal];
        let _: () = msg_send![alert, release];

        response == NS_ALERT_FIRST_BUTTON_RETURN
    }
}

/// Wrap a NUL-terminated C string in an autoreleased NSString.
///
/// # Safety
/// Must be called on the main thread, where AppKit keeps an autorelease pool
/// around for the duration of the current event loop iteration.
#[allow(unexpected_cfgs)]
unsafe fn ns_string(text: &std::ffi::CStr) -> *mut objc::runtime::Object {
    use objc::runtime::Object;
    use objc::{class, msg_send, sel, sel_impl};
    let s: *mut Object = msg_send![class!(NSString), stringWithUTF8String: text.as_ptr()];
    s
}

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGMainDisplayID() -> u32;
    fn CGDisplayPixelsHigh(display: u32) -> usize;
}

// From libSystem, which every macOS binary links; avoids adding the libc crate.
extern "C" {
    fn pthread_main_np() -> i32;
}

/// AppKit's NSPoint, passed by value to `setFrameTopLeftPoint:`.
#[repr(C)]
struct NsPoint {
    x: f64,
    y: f64,
}

/// Move a window's top-left corner to a global position in points, applying it
/// before this call returns.
///
/// Tauri's `set_position` queues the move on the main dispatch queue, so when it
/// runs on the main thread right before `show()` the window appears at its old
/// position and jumps a moment later. Doing the move synchronously avoids that.
/// Must run on the main thread; returns an error otherwise so the caller can
/// fall back to `set_position`.
// The `objc` crate's `msg_send!` macro expands a `cfg(feature = "cargo-clippy")`
// check that clippy's stable check-cfg lint doesn't recognize; this is upstream, not ours.
#[allow(unexpected_cfgs)]
pub fn set_window_top_left_sync(window: &tauri::WebviewWindow, x: f64, y: f64) -> Result<(), String> {
    use objc::runtime::Object;
    use objc::{msg_send, sel, sel_impl};

    if unsafe { pthread_main_np() } == 0 {
        return Err("not on the main thread".to_string());
    }
    let ns_window = window.ns_window().map_err(|e| e.to_string())? as *mut Object;
    if ns_window.is_null() {
        return Err("no native window".to_string());
    }
    // AppKit's origin is the bottom-left of the main display, y growing upwards;
    // flip the top-left based position the same way tao does.
    let main_height = unsafe { CGDisplayPixelsHigh(CGMainDisplayID()) } as f64;
    let point = NsPoint { x, y: main_height - y };
    unsafe {
        let _: () = msg_send![ns_window, setFrameTopLeftPoint: point];
    }
    Ok(())
}

/// NSWindowCollectionBehaviorCanJoinAllSpaces.
const CAN_JOIN_ALL_SPACES: usize = 1 << 0;
/// NSWindowCollectionBehaviorIgnoresCycle: not in the Cmd+` window cycle.
const IGNORES_CYCLE: usize = 1 << 6;
/// NSWindowCollectionBehaviorFullScreenAuxiliary: may appear over full-screen apps.
const FULL_SCREEN_AUXILIARY: usize = 1 << 8;
/// NSStatusWindowLevel, above normal and floating windows.
const STATUS_WINDOW_LEVEL: isize = 25;

/// Let an overlay window appear on every Space and over full-screen apps, above
/// floating windows, and keep it out of the window cycle. Must run on the main
/// thread.
// The `objc` crate's `msg_send!` macro expands a `cfg(feature = "cargo-clippy")`
// check that clippy's stable check-cfg lint doesn't recognize; this is upstream, not ours.
#[allow(unexpected_cfgs)]
pub fn configure_overlay_window(window: &tauri::WebviewWindow) -> Result<(), String> {
    use objc::runtime::Object;
    use objc::{msg_send, sel, sel_impl};

    if unsafe { pthread_main_np() } == 0 {
        return Err("not on the main thread".to_string());
    }
    let ns_window = window.ns_window().map_err(|e| e.to_string())? as *mut Object;
    if ns_window.is_null() {
        return Err("no native window".to_string());
    }
    let behavior = CAN_JOIN_ALL_SPACES | IGNORES_CYCLE | FULL_SCREEN_AUXILIARY;
    unsafe {
        let _: () = msg_send![ns_window, setCollectionBehavior: behavior];
        let _: () = msg_send![ns_window, setLevel: STATUS_WINDOW_LEVEL];
    }
    Ok(())
}
