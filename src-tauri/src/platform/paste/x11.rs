//! Linux X11: the active window through EWMH `_NET_ACTIVE_WINDOW`, and Ctrl+V
//! through the XTEST extension. Each call opens its own short connection.
//! Not compiled or run on the macOS development machine; covered by the
//! manual Linux script only. Terminals that paste with Ctrl+Shift+V do not
//! receive the paste.

use std::time::Instant;

use x11rb::connection::{Connection, RequestConnection};
use x11rb::protocol::xproto::{
    self, AtomEnum, ClientMessageEvent, ConnectionExt as _, EventMask, KeyButMask, Window,
};
use x11rb::protocol::xtest::{self, ConnectionExt as _};
use x11rb::rust_connection::RustConnection;
use x11rb::wrapper::ConnectionExt as _;

use super::{FOCUS_POLL_INTERVAL, FOCUS_RESTORE_TIMEOUT};

/// XK_Control_L.
const KEYSYM_CONTROL_L: u32 = 0xffe3;
/// XK_v.
const KEYSYM_V: u32 = 0x0076;

fn connect() -> Result<(RustConnection, Window), String> {
    let (conn, screen) =
        x11rb::connect(None).map_err(|e| format!("Could not connect to the X server: {e}"))?;
    let root = conn
        .setup()
        .roots
        .get(screen)
        .map(|s| s.root)
        .ok_or_else(|| "The X server reported no screen".to_string())?;
    Ok((conn, root))
}

fn atom(conn: &RustConnection, name: &[u8]) -> Result<u32, String> {
    conn.intern_atom(false, name)
        .map_err(|e| e.to_string())?
        .reply()
        .map(|r| r.atom)
        .map_err(|e| e.to_string())
}

fn active_on(conn: &RustConnection, root: Window) -> Option<Window> {
    let net_active = atom(conn, b"_NET_ACTIVE_WINDOW").ok()?;
    let reply = conn
        .get_property(false, root, net_active, AtomEnum::WINDOW, 0, 1)
        .ok()?
        .reply()
        .ok()?;
    let window = reply.value32()?.next()?;
    (window != 0).then_some(window)
}

fn window_pid(conn: &RustConnection, window: Window) -> Option<u32> {
    let pid_atom = atom(conn, b"_NET_WM_PID").ok()?;
    let reply = conn
        .get_property(false, window, pid_atom, AtomEnum::CARDINAL, 0, 1)
        .ok()?
        .reply()
        .ok()?;
    // Consume the borrowing iterator inside the expression so nothing that
    // borrows `reply` outlives it.
    reply.value32().and_then(|mut values| values.next())
}

/// The active window, unless it belongs to this process.
pub fn active_window() -> Option<u32> {
    let (conn, root) = connect().ok()?;
    let window = active_on(&conn, root)?;
    if window_pid(&conn, window) == Some(std::process::id()) {
        return None;
    }
    Some(window)
}

/// Ask the window manager to activate `raw` and wait until it reports it.
pub fn restore(raw: i64) -> Result<(), String> {
    let window = u32::try_from(raw).map_err(|_| "invalid window id".to_string())?;
    let (conn, root) = connect()?;
    let net_active = atom(&conn, b"_NET_ACTIVE_WINDOW")?;
    // Source indication 2 (pager) asks the window manager to honour the
    // request even with focus stealing prevention.
    let event = ClientMessageEvent::new(32, window, net_active, [2u32, 0, 0, 0, 0]);
    conn.send_event(
        false,
        root,
        EventMask::SUBSTRUCTURE_REDIRECT | EventMask::SUBSTRUCTURE_NOTIFY,
        event,
    )
    .map_err(|e| e.to_string())?;
    conn.flush().map_err(|e| e.to_string())?;
    let start = Instant::now();
    loop {
        if active_on(&conn, root) == Some(window) {
            return Ok(());
        }
        if start.elapsed() >= FOCUS_RESTORE_TIMEOUT {
            return Err("The window manager did not bring the previous window back".to_string());
        }
        std::thread::sleep(FOCUS_POLL_INTERVAL);
    }
}

/// Whether Ctrl, Shift, Alt (Mod1) or Super (Mod4) is held. None if the X
/// server cannot be asked.
pub fn modifiers_held() -> Option<bool> {
    let (conn, root) = connect().ok()?;
    let reply = conn.query_pointer(root).ok()?.reply().ok()?;
    let mask = u16::from(reply.mask);
    let watched = u16::from(KeyButMask::CONTROL)
        | u16::from(KeyButMask::SHIFT)
        | u16::from(KeyButMask::MOD1)
        | u16::from(KeyButMask::MOD4);
    Some(mask & watched != 0)
}

fn xtest_available(conn: &RustConnection) -> bool {
    matches!(conn.extension_information(xtest::X11_EXTENSION_NAME), Ok(Some(_)))
}

/// Why pasting cannot work in this X session, if it cannot.
pub fn missing_support() -> Option<String> {
    match connect() {
        Err(e) => Some(e),
        Ok((conn, _)) if !xtest_available(&conn) => Some(
            "The X server has no XTEST extension, which automatic paste needs. The clip is on \
             the clipboard."
                .to_string(),
        ),
        Ok(_) => None,
    }
}

fn keycode_for(conn: &RustConnection, keysym: u32) -> Result<u8, String> {
    let setup = conn.setup();
    let (min, max) = (setup.min_keycode, setup.max_keycode);
    let count = max.saturating_sub(min).saturating_add(1);
    let mapping = conn
        .get_keyboard_mapping(min, count)
        .map_err(|e| e.to_string())?
        .reply()
        .map_err(|e| e.to_string())?;
    let per = usize::from(mapping.keysyms_per_keycode.max(1));
    let index = mapping
        .keysyms
        .iter()
        .position(|&k| k == keysym)
        .ok_or_else(|| format!("No key produces keysym {keysym:#x} in this layout"))?;
    u8::try_from(index / per)
        .ok()
        .and_then(|offset| min.checked_add(offset))
        .ok_or_else(|| "Key code out of range".to_string())
}

/// Send Ctrl+V through XTEST.
pub fn send_paste() -> Result<(), String> {
    let (conn, root) = connect()?;
    if !xtest_available(&conn) {
        return Err(missing_support().unwrap_or_else(|| "XTEST is not available".to_string()));
    }
    let control = keycode_for(&conn, KEYSYM_CONTROL_L)?;
    let v = keycode_for(&conn, KEYSYM_V)?;
    let time = u32::from(xproto::Time::CURRENT_TIME);
    for (kind, code) in [
        (xproto::KEY_PRESS_EVENT, control),
        (xproto::KEY_PRESS_EVENT, v),
        (xproto::KEY_RELEASE_EVENT, v),
        (xproto::KEY_RELEASE_EVENT, control),
    ] {
        conn.xtest_fake_input(kind, code, time, root, 0, 0, 0)
            .map_err(|e| e.to_string())?;
    }
    conn.sync().map_err(|e| e.to_string())?;
    tracing::debug!("paste: Ctrl+V sent through XTEST");
    Ok(())
}
