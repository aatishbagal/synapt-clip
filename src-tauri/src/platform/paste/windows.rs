//! Windows: foreground window by HWND, Ctrl+V through SendInput, and a token
//! check for elevated targets, which silently drop input from normal apps.
//! Not compiled or run on the macOS development machine; covered by the
//! manual Windows script only.

use std::ffi::c_void;
use std::time::{Duration, Instant};

use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, HWND};
use windows_sys::Win32::Security::{GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY};
use windows_sys::Win32::System::Threading::{
    GetCurrentProcess, GetCurrentProcessId, OpenProcess, OpenProcessToken,
    PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP,
    VK_CONTROL, VK_LWIN, VK_MENU, VK_RWIN, VK_SHIFT,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetForegroundWindow, GetWindowLongPtrW, GetWindowThreadProcessId, IsWindow,
    SetForegroundWindow, SetWindowLongPtrW, GWL_EXSTYLE, WS_EX_APPWINDOW, WS_EX_TOOLWINDOW,
};

use super::{FOCUS_POLL_INTERVAL, FOCUS_RESTORE_TIMEOUT};

/// Virtual key code of V.
const VK_V: u16 = 0x56;
/// An unassigned virtual key, pressed between a held Alt and its release so
/// the release does not open the target app's menu bar.
const VK_UNASSIGNED: u16 = 0xE8;

fn to_hwnd(raw: i64) -> HWND {
    raw as isize as HWND
}

fn window_pid(hwnd: HWND) -> u32 {
    let mut pid = 0u32;
    unsafe { GetWindowThreadProcessId(hwnd, &mut pid) };
    pid
}

/// The foreground window, unless it belongs to this process.
pub fn foreground_window() -> Option<i64> {
    let hwnd = unsafe { GetForegroundWindow() };
    if hwnd.is_null() {
        return None;
    }
    if window_pid(hwnd) == unsafe { GetCurrentProcessId() } {
        return None;
    }
    Some(hwnd as isize as i64)
}

/// Bring `raw` back to the foreground and wait until it is.
pub fn restore(raw: i64) -> Result<(), String> {
    let hwnd = to_hwnd(raw);
    if unsafe { IsWindow(hwnd) } == 0 {
        return Err("The previous window has closed".to_string());
    }
    // Allowed because SynaptClip owned the foreground while the picker was up.
    unsafe { SetForegroundWindow(hwnd) };
    let start = Instant::now();
    loop {
        if unsafe { GetForegroundWindow() } == hwnd {
            return Ok(());
        }
        if start.elapsed() >= FOCUS_RESTORE_TIMEOUT {
            return Err("Windows did not bring the previous window back".to_string());
        }
        std::thread::sleep(FOCUS_POLL_INTERVAL);
    }
}

/// Whether the process behind `process` runs elevated. None if its token
/// cannot be read, which for a normal app means the target is elevated or
/// otherwise protected.
fn token_elevated(process: HANDLE) -> Option<bool> {
    unsafe {
        let mut token: HANDLE = std::ptr::null_mut();
        if OpenProcessToken(process, TOKEN_QUERY, &mut token) == 0 {
            return None;
        }
        let mut elevation = TOKEN_ELEVATION { TokenIsElevated: 0 };
        let mut returned = 0u32;
        let ok = GetTokenInformation(
            token,
            TokenElevation,
            &mut elevation as *mut TOKEN_ELEVATION as *mut c_void,
            std::mem::size_of::<TOKEN_ELEVATION>() as u32,
            &mut returned,
        );
        CloseHandle(token);
        (ok != 0).then_some(elevation.TokenIsElevated != 0)
    }
}

/// Why input would not reach `raw`: Windows drops keystrokes sent from a
/// normal app to an elevated (administrator) window without any error, so this
/// is checked up front.
pub fn blocked_reason(raw: i64) -> Option<String> {
    if token_elevated(unsafe { GetCurrentProcess() }) == Some(true) {
        return None;
    }
    let pid = window_pid(to_hwnd(raw));
    if pid == 0 {
        return None;
    }
    let target = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    let elevated = if target.is_null() {
        None
    } else {
        let e = token_elevated(target);
        unsafe { CloseHandle(target) };
        e
    };
    match elevated {
        Some(false) => None,
        _ => Some(
            "The previous window runs as administrator, so Windows blocks typed input from \
             SynaptClip. The clip is on the clipboard."
                .to_string(),
        ),
    }
}

fn key_down(vk: u16) -> bool {
    (unsafe { GetAsyncKeyState(i32::from(vk)) } as u16) & 0x8000 != 0
}

/// Whether Ctrl, Alt, Shift or a Windows key is physically held.
pub fn modifiers_held() -> bool {
    [VK_CONTROL, VK_MENU, VK_SHIFT, VK_LWIN, VK_RWIN].into_iter().any(key_down)
}

fn key(vk: u16, up: bool) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: vk,
                wScan: 0,
                dwFlags: if up { KEYEVENTF_KEYUP } else { 0 },
                time: 0,
                dwExtraInfo: 0,
            },
        },
    }
}

/// Send Ctrl+V. When modifiers are still held, release Alt, Shift and the
/// Windows keys first (behind an unassigned key so Alt does not open a menu),
/// so the target sees a plain Ctrl+V.
pub fn send_paste(modifiers_still_held: bool) -> Result<(), String> {
    let mut inputs = Vec::new();
    if modifiers_still_held {
        inputs.push(key(VK_UNASSIGNED, false));
        inputs.push(key(VK_UNASSIGNED, true));
        for vk in [VK_MENU, VK_SHIFT, VK_LWIN, VK_RWIN] {
            if key_down(vk) {
                inputs.push(key(vk, true));
            }
        }
    }
    inputs.extend([
        key(VK_CONTROL, false),
        key(VK_V, false),
        key(VK_V, true),
        key(VK_CONTROL, true),
    ]);
    let sent = unsafe {
        SendInput(inputs.len() as u32, inputs.as_ptr(), std::mem::size_of::<INPUT>() as i32)
    };
    if sent as usize != inputs.len() {
        return Err(format!("Windows accepted {sent} of {} key events", inputs.len()));
    }
    // Let the target pump the input before anything else changes focus.
    std::thread::sleep(Duration::from_millis(10));
    tracing::debug!("paste: Ctrl+V sent");
    Ok(())
}

/// Mark the window as a tool window so Alt+Tab and the taskbar skip it.
pub fn hide_from_task_switcher(window: &tauri::WebviewWindow) {
    let hwnd = match window.hwnd() {
        Ok(h) => h.0 as HWND,
        Err(e) => {
            tracing::warn!("picker: no native window handle: {e}");
            return;
        }
    };
    unsafe {
        let style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        let style = (style | WS_EX_TOOLWINDOW as isize) & !(WS_EX_APPWINDOW as isize);
        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, style);
    }
}
