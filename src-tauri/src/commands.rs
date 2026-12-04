use std::collections::HashMap;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::dsa::PersistentList;
use crate::platform::{detect_backend, ClipboardBackend};
use crate::storage::Clip;
use crate::AppState;

#[tauri::command]
pub async fn get_clips(
    state: State<'_, AppState>,
    category: Option<String>,
    limit: Option<i64>,
) -> Result<Vec<Clip>, String> {
    let cap = limit.unwrap_or(500);
    match category.as_deref() {
        Some(c) if !c.is_empty() => state
            .db
            .get_clips_by_category(c)
            .await
            .map(|mut v| {
                if (v.len() as i64) > cap {
                    v.truncate(cap as usize);
                }
                v
            })
            .map_err(|e| e.to_string()),
        _ => state
            .db
            .get_recent_clips(cap)
            .await
            .map_err(|e| e.to_string()),
    }
}

#[tauri::command]
pub async fn get_pinned_clips(state: State<'_, AppState>) -> Result<Vec<Clip>, String> {
    state
        .db
        .get_pinned_clips()
        .await
        .map_err(|e| e.to_string())
}

/// Put a stored clip on the clipboard without recording it again.
#[tauri::command]
pub async fn copy_clip(state: State<'_, AppState>, id: i64) -> Result<(), String> {
    let clip = state
        .db
        .get_clip_by_id(id)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Clip not found".to_string())?;

    crate::clipboard::self_copy::copy_text(&state.self_copy, &state.clipboard_writer, clip.content)
        .await
}

#[tauri::command]
pub async fn delete_clip(
    app: AppHandle,
    state: State<'_, AppState>,
    id: i64,
) -> Result<(), String> {
    state
        .db
        .soft_delete_clip(id)
        .await
        .map_err(|e| e.to_string())?;
    state.search_engine.lock().await.remove_clip(id, "");
    state.clip_index.lock().await.remove(id);

    {
        let mut history = state.clip_history.lock().await;
        let index = history.current().iter().position(|c| c.id == id);
        if let Some(idx) = index {
            let new_version = history.current().remove_at(idx);
            history.push(new_version);
        }
    }

    let _ = app.emit("clip:deleted", id);
    Ok(())
}

#[tauri::command]
pub async fn undo_delete(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<Clip>, String> {
    let restored_id = {
        let mut history = state.clip_history.lock().await;
        let before: std::collections::HashSet<i64> =
            history.current().iter().map(|c| c.id).collect();
        match history.undo() {
            Some(restored) => {
                let after: std::collections::HashSet<i64> =
                    restored.iter().map(|c| c.id).collect();
                after.difference(&before).copied().next()
            }
            None => None,
        }
    };

    let Some(id) = restored_id else {
        return Ok(None);
    };

    let clip = state
        .db
        .restore_clip(id)
        .await
        .map_err(|e| e.to_string())?;

    if let Some(ref c) = clip {
        state.search_engine.lock().await.index_clip(c.id, &c.content);
        let _ = app.emit("clip:restored", c);
    }
    Ok(clip)
}

#[tauri::command]
pub async fn get_clip_groups(state: State<'_, AppState>) -> Result<Vec<Vec<i64>>, String> {
    let mut mgr = state.group_manager.lock().await;
    Ok(mgr.all_groups())
}

#[tauri::command]
pub async fn get_group_for_clip(
    state: State<'_, AppState>,
    clip_id: i64,
) -> Result<Vec<i64>, String> {
    let mut mgr = state.group_manager.lock().await;
    Ok(mgr.get_group(clip_id))
}

#[tauri::command]
pub async fn clear_all_clips(state: State<'_, AppState>) -> Result<(), String> {
    state
        .db
        .clear_all_clips()
        .await
        .map_err(|e| e.to_string())
}

#[derive(Debug, Clone, Serialize)]
pub struct SearchResultDto {
    pub clip_id: i64,
    pub score: f32,
    pub match_type: String,
    pub match_positions: Vec<(usize, usize)>,
}

#[tauri::command]
pub async fn search_clips(
    state: State<'_, AppState>,
    query: String,
) -> Result<Vec<SearchResultDto>, String> {
    let ranked = crate::search::ranked::ranked_search(
        &state.db,
        &state.search_engine,
        &state.clip_index,
        &query,
    )
    .await
    .map_err(|e| e.to_string())?;
    let results = ranked.results;

    Ok(results
        .into_iter()
        .take(50)
        .map(|r| SearchResultDto {
            clip_id: r.clip_id,
            score: r.score,
            match_type: r.match_type.as_str().to_string(),
            match_positions: r.match_positions,
        })
        .collect())
}

#[tauri::command]
pub async fn toggle_pin(state: State<'_, AppState>, clip_id: i64) -> Result<bool, String> {
    let new_pinned = state
        .db
        .toggle_pin(clip_id)
        .await
        .map_err(|e| e.to_string())?;

    if let Ok(Some(clip)) = state.db.get_clip_by_id(clip_id).await {
        let new_score = crate::clip_score(&clip.created_at, new_pinned);
        state.clip_index.lock().await.update_score(clip_id, new_score);
    }

    Ok(new_pinned)
}

#[tauri::command]
pub async fn assign_category(
    state: State<'_, AppState>,
    clip_id: i64,
    category: Option<String>,
) -> Result<(), String> {
    state
        .db
        .assign_category(clip_id, category.as_deref())
        .await
        .map_err(|e| e.to_string())
}

/// Every category, each flagged as built-in or user-created.
#[tauri::command]
pub async fn get_categories(
    state: State<'_, AppState>,
) -> Result<Vec<crate::storage::CategoryRow>, String> {
    state
        .db
        .get_categories_with_type()
        .await
        .map_err(|e| e.to_string())
}

/// Delete a user-created category. Built-in categories are refused by the store.
#[tauri::command]
pub async fn delete_category(state: State<'_, AppState>, name: String) -> Result<(), String> {
    state
        .db
        .delete_category_user_only(&name)
        .await
        .map_err(|e| e.to_string())
}

/// Turn auto-tagging for a system category on or off.
#[tauri::command]
pub async fn set_system_category_enabled(
    category: String,
    enabled: bool,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let key = crate::category_detect::enabled_setting_key(&category);
    state
        .db
        .set_setting(&key, if enabled { "true" } else { "false" })
        .await
        .map_err(|e| e.to_string())
}

/// Report whether auto-tagging is on for a system category. Defaults to on.
#[tauri::command]
pub async fn get_system_category_enabled(
    category: String,
    state: State<'_, AppState>,
) -> Result<bool, String> {
    let key = crate::category_detect::enabled_setting_key(&category);
    let value = state.db.get_setting(&key).await.map_err(|e| e.to_string())?;
    Ok(value.as_deref() != Some("false"))
}

/// The built-in category names, in detection order.
#[tauri::command]
pub fn get_system_categories() -> Vec<&'static str> {
    crate::category_detect::SYSTEM_CATEGORIES.to_vec()
}

#[tauri::command]
pub async fn bulk_delete(
    app: AppHandle,
    state: State<'_, AppState>,
    clip_ids: Vec<i64>,
) -> Result<(), String> {
    state
        .db
        .bulk_delete(clip_ids.clone())
        .await
        .map_err(|e| e.to_string())?;

    {
        let mut engine = state.search_engine.lock().await;
        for id in &clip_ids {
            engine.remove_clip(*id, "");
        }
    }

    {
        let mut history = state.clip_history.lock().await;
        for id in &clip_ids {
            if let Some(idx) = history.current().iter().position(|c| c.id == *id) {
                let v = history.current().remove_at(idx);
                history.push(v);
            }
        }
    }

    for id in &clip_ids {
        let _ = app.emit("clip:deleted", id);
    }
    Ok(())
}

#[tauri::command]
pub async fn clear_history(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<u64, String> {
    let count = state
        .db
        .clear_history()
        .await
        .map_err(|e| e.to_string())?;

    let remaining = state
        .db
        .get_recent_clips(5000)
        .await
        .map_err(|e| e.to_string())?;

    {
        let mut engine = state.search_engine.lock().await;
        *engine = crate::search::engine::SearchEngine::new();
        for c in &remaining {
            engine.index_clip(c.id, &c.content);
        }
    }

    {
        let mut history = state.clip_history.lock().await;
        let mut rebuilt: PersistentList<Clip> = PersistentList::new();
        for c in remaining.iter().rev() {
            rebuilt = rebuilt.prepend(c.clone());
        }
        history.push(rebuilt);
    }

    let _ = app.emit("history:cleared", count);
    Ok(count)
}

#[tauri::command]
pub async fn get_settings(state: State<'_, AppState>) -> Result<HashMap<String, String>, String> {
    state
        .db
        .get_all_settings()
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn set_setting(
    app: AppHandle,
    state: State<'_, AppState>,
    key: String,
    value: String,
) -> Result<(), String> {
    if key == crate::window_placement::WINDOW_SCREEN_KEY
        && !crate::window_placement::is_valid_screen_value(&value)
    {
        return Err(format!("window_screen must be cursor or primary, not {value:?}"));
    }
    crate::picker::settings::validate_generic(&key, &value)?;
    if key == "hotkey" {
        if crate::hotkey::uses_portal() {
            return Err("Change this shortcut through desktop shortcut settings".into());
        }
        if crate::hotkey::shortcuts_equal(&value, &crate::picker::settings::cached().hotkey) {
            return Err("This shortcut already opens Quick Paste".into());
        }
        crate::hotkey::register_hotkey(&app, &value).await?;
    }
    state
        .db
        .set_setting(&key, &value)
        .await
        .map_err(|e| e.to_string())?;

    match key.as_str() {
        "history_limit" => {
            if let Ok(limit) = value.parse::<i64>() {
                if limit > 0 {
                    state
                        .db
                        .enforce_history_limit(limit)
                        .await
                        .map_err(|e| e.to_string())?;
                }
            }
        }
        "expiry_days" => {
            if let Ok(days) = value.parse::<i64>() {
                if days > 0 {
                    state
                        .db
                        .expire_older_than_days(days)
                        .await
                        .map_err(|e| e.to_string())?;
                }
            }
        }
        crate::window_placement::WINDOW_SCREEN_KEY => {
            crate::window_placement::set_cached_mode(
                crate::window_placement::parse_screen_mode(Some(&value)),
            );
        }
        "theme" => {
            let _ = app.emit("settings:theme_changed", &value);
        }
        "hotkey" => {
            let _ = app.emit("settings:hotkey_changed", &value);
        }
        crate::picker::settings::PANEL_ENTER_ACTION_KEY => {
            let _ = app.emit("settings:panel_enter_action_changed", &value);
        }
        k if crate::picker::settings::is_picker_key(k) => {
            crate::picker::settings::update_cached(k, &value);
            let _ = app.emit("settings:paste_picker_changed", crate::picker::settings::cached());
        }
        _ => {}
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize)]
pub struct PlatformInfo {
    pub backend: String,
    pub session_type: String,
    pub gch_installed: bool,
    pub os: String,
}

#[tauri::command]
pub async fn get_platform_info() -> Result<PlatformInfo, String> {
    let backend = detect_backend();
    let backend_str = match backend {
        ClipboardBackend::Arboard => "arboard",
        ClipboardBackend::WlrDataControl => "wlr",
        ClipboardBackend::GchFile
        | ClipboardBackend::GchNotEnabled
        | ClipboardBackend::GchNotInstalled => "gch",
        ClipboardBackend::Unsupported => "unsupported",
    }
    .to_string();

    let session_type = if cfg!(target_os = "windows") {
        "windows".to_string()
    } else {
        std::env::var("XDG_SESSION_TYPE").unwrap_or_else(|_| "x11".to_string())
    };

    let gch_installed = crate::clipboard::gch::detect_gch().installed;

    Ok(PlatformInfo {
        backend: backend_str,
        session_type,
        gch_installed,
        os: std::env::consts::OS.to_string(),
    })
}

/// Release the global hotkey while the settings recorder is capturing keys.
///
/// Without this the OS consumes the current combination before the webview sees
/// it, so pressing it in the recorder triggers the panel instead of being
/// recorded. Always paired with `resume_hotkey`.
#[tauri::command]
pub async fn pause_hotkey(app: AppHandle) -> Result<(), String> {
    crate::hotkey::unregister_hotkey(&app)
}

/// Re-register the stored panel and paste picker hotkeys after the recorder
/// closes.
///
/// Reads the preferences back from the database rather than trusting the
/// caller, so a cancelled recording restores exactly what was in effect before.
#[tauri::command]
pub async fn resume_hotkey(
    app: AppHandle,
    state: tauri::State<'_, crate::AppState>,
) -> Result<(), String> {
    let hotkey = state
        .db
        .get_setting("hotkey")
        .await
        .map_err(|e| e.to_string())?
        .unwrap_or_else(|| crate::hotkey::DEFAULT_HOTKEY.to_string());
    let picker = state
        .db
        .get_setting(crate::picker::settings::HOTKEY_KEY)
        .await
        .map_err(|e| e.to_string())?
        .filter(|v| !v.trim().is_empty())
        .unwrap_or_else(|| crate::picker::settings::DEFAULT_HOTKEY.to_string());
    crate::hotkey::resume_all(&app, &hotkey, &picker).await
}

/// Every paste picker preference, with defaults for unset values.
#[tauri::command]
pub fn get_paste_picker_settings() -> crate::picker::settings::PickerSettings {
    crate::picker::settings::cached()
}

/// Change the paste picker shortcut. It is registered before it is saved, so on
/// any failure the previous shortcut stays active and stored.
#[tauri::command]
pub async fn set_paste_picker_hotkey(
    app: AppHandle,
    state: State<'_, AppState>,
    hotkey: String,
) -> Result<(), crate::hotkey::HotkeyError> {
    use crate::hotkey::{HotkeyError, HotkeyErrorKind};
    use crate::picker::settings::HOTKEY_KEY;

    if crate::hotkey::uses_portal() {
        return Err(HotkeyError::new(
            HotkeyErrorKind::RegistrationFailed,
            "Change this shortcut through desktop shortcut settings",
        ));
    }
    let panel = state
        .db
        .get_setting("hotkey")
        .await
        .map_err(|e| HotkeyError::new(HotkeyErrorKind::RegistrationFailed, e.to_string()))?
        .unwrap_or_else(|| crate::hotkey::DEFAULT_HOTKEY.to_string());
    let hotkey = crate::hotkey::validate_picker_hotkey(&hotkey, &panel)?;
    let previous = crate::picker::settings::cached().hotkey;
    crate::hotkey::register_picker_hotkey(&app, &hotkey)
        .await
        .map_err(|e| HotkeyError::new(HotkeyErrorKind::RegistrationFailed, e))?;
    if let Err(e) = state.db.set_setting(HOTKEY_KEY, &hotkey).await {
        // Keep the OS binding in step with what is stored.
        if let Err(restore) = crate::hotkey::register_picker_hotkey(&app, &previous).await {
            tracing::warn!("hotkey: could not restore the paste picker shortcut: {restore}");
        }
        return Err(HotkeyError::new(
            HotkeyErrorKind::RegistrationFailed,
            format!("Could not save the shortcut: {e}"),
        ));
    }
    crate::picker::settings::update_cached(HOTKEY_KEY, &hotkey);
    let _ = app.emit("settings:paste_picker_changed", crate::picker::settings::cached());
    Ok(())
}

/// Choose the clip at `index` in the open picker's list. The index is resolved
/// against the list kept in Rust; the window never sends clip text.
#[tauri::command]
pub async fn picker_choose(
    app: AppHandle,
    index: usize,
) -> Result<crate::picker::ChooseResult, String> {
    crate::picker::choose(&app, index).await
}

/// Copy a panel clip and paste it into the app that was in front before the
/// panel opened: the Enter key when panel_enter_action is paste. Uses the
/// paste picker's flow. When paste is not possible the clip is only copied,
/// the panel stays open, and the result says why.
#[tauri::command]
pub async fn paste_clip_from_panel(
    app: AppHandle,
    state: State<'_, AppState>,
    id: i64,
) -> Result<crate::picker::ChooseResult, String> {
    let clip = state
        .db
        .get_clip_by_id(id)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Clip not found".to_string())?;
    Ok(crate::picker::paste_from_panel(&app, clip.id, clip.content).await)
}

/// Close the picker without choosing.
#[tauri::command]
pub fn picker_cancel(app: AppHandle) {
    crate::picker::cancel(&app, true);
}

/// The list for the current open, for a picker window that has just loaded.
#[tauri::command]
pub fn picker_snapshot() -> Option<crate::picker::PickerSnapshot> {
    crate::picker::current_snapshot()
}

/// Whether automatic paste works in this session. Never shows a prompt.
#[tauri::command]
pub fn get_paste_support() -> crate::platform::paste::PasteSupport {
    crate::platform::paste::support()
}

/// Start, renew or stop Quick Paste practice for the calling window. While it
/// runs and that window has focus, the Quick Paste shortcut is sent to the
/// window as a practice press instead of opening Quick Paste. Memory only.
#[tauri::command]
pub async fn set_quick_paste_practice(window: tauri::WebviewWindow, on: bool) {
    let app = window.app_handle();
    if on {
        crate::practice::start(app, window.label());
    } else {
        crate::practice::stop(app, window.label());
    }
}

/// Show the practice Quick Paste strip with clip `selected` highlighted, where
/// Quick Paste would open, or hide it when `selected` is None. Only for the
/// window that is practising; it draws made-up clips and reads no history.
#[tauri::command]
pub async fn set_quick_paste_practice_strip(
    window: tauri::WebviewWindow,
    selected: Option<usize>,
    theme: String,
) -> Result<(), String> {
    let app = window.app_handle();
    match selected {
        Some(index) if crate::practice::is_running_for(window.label()) => {
            crate::practice_strip::show(app, index, &theme)
        }
        _ => {
            crate::practice_strip::hide(app);
            Ok(())
        }
    }
}

/// Show the system permission prompt that automatic paste needs. Only called
/// when the user asks; nothing prompts at startup. On macOS it also opens the
/// Accessibility page of System Settings, because macOS shows its own prompt
/// only once per app.
#[tauri::command]
pub fn request_paste_permission(app: AppHandle) -> crate::platform::paste::PasteSupport {
    let support = crate::platform::paste::request_permission();
    #[cfg(target_os = "macos")]
    if support.needs_permission && !support.permission_granted {
        use tauri_plugin_opener::OpenerExt;
        if let Err(e) = app.opener().open_url(
            crate::platform::paste::macos::ACCESSIBILITY_SETTINGS_URL,
            None::<&str>,
        ) {
            tracing::warn!("paste: could not open the Accessibility settings: {e}");
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = app;
    support
}

/// Whether the paste picker shortcut is registered, and why not when it is not.
#[tauri::command]
pub fn get_paste_picker_status(app: AppHandle) -> crate::picker::PickerStatus {
    crate::picker::status_from(crate::hotkey::slot_info(&app, crate::hotkey::HotkeySlot::Picker))
}

/// Report whether the configured global hotkey is currently registered with the OS.
#[tauri::command]
pub async fn get_hotkey_status(app: AppHandle) -> Result<bool, String> {
    Ok(crate::hotkey::is_hotkey_registered(&app))
}

/// Show and focus the dedicated settings window.
#[tauri::command]
pub async fn open_settings(app: AppHandle) -> Result<(), String> {
    let window = app
        .get_webview_window("settings")
        .ok_or_else(|| "settings window not found".to_string())?;
    let panel = app.get_webview_window("main");
    crate::window_placement::position_settings_with_panel(&window, panel.as_ref());
    window.show().map_err(|e| e.to_string())?;
    window.set_focus().map_err(|e| e.to_string())?;
    Ok(())
}

/// Hide the panel, resetting it first so its next show animates cleanly.
#[tauri::command]
pub async fn hide_window(app: AppHandle) -> Result<(), String> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "main window not found".to_string())?;
    crate::entrance::hide(&window);
    Ok(())
}

/// Hide the dedicated settings window.
#[tauri::command]
pub async fn close_settings(app: AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("settings") {
        crate::practice::end_for_window(&app, "settings");
        window.hide().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Enable or disable launching SynaptClip automatically on login.
#[tauri::command]
pub async fn set_autostart(enabled: bool, _app: AppHandle) -> Result<(), String> {
    let exe_path = std::env::current_exe()
        .map_err(|e| e.to_string())?
        .to_string_lossy()
        .to_string();
    if enabled {
        crate::platform::autostart::enable(&exe_path).map_err(|e| e.to_string())
    } else {
        crate::platform::autostart::disable().map_err(|e| e.to_string())
    }
}

/// Report whether SynaptClip is configured to launch on login.
#[tauri::command]
pub async fn get_autostart() -> Result<bool, String> {
    crate::platform::autostart::is_enabled().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_ranked_clips(
    state: State<'_, AppState>,
    limit: usize,
) -> Result<Vec<i64>, String> {
    Ok(state.clip_index.lock().await.top_n(limit))
}

#[tauri::command]
pub async fn get_log_path() -> Result<String, String> {
    Ok(crate::log_file_path()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|| "unavailable".to_string()))
}

/// Path of the crash log, or None when no crash has been recorded.
///
/// Distinct from [`get_log_path`], which points at the ordinary tracing log.
/// Returning None for a missing file lets the UI offer the crash log only when
/// there is actually something in it.
#[tauri::command]
pub fn get_crash_log_path() -> Option<String> {
    crate::crash::log_path()
        .filter(|p| p.is_file())
        .map(|p| p.to_string_lossy().to_string())
}

/// Settings key set once the first-launch setup flow has been finished.
const ONBOARDING_COMPLETE_KEY: &str = "onboarding_complete";

/// Whether onboarding is still pending for a stored `onboarding_complete` value.
fn onboarding_pending(value: Option<&str>) -> bool {
    value != Some("true")
}

/// Whether the first-launch setup flow still needs to run.
#[tauri::command]
pub async fn is_first_launch(state: State<'_, AppState>) -> Result<bool, String> {
    let value = state
        .db
        .get_setting(ONBOARDING_COMPLETE_KEY)
        .await
        .map_err(|e| e.to_string())?;
    Ok(onboarding_pending(value.as_deref()))
}

/// Show and focus the panel. The panel starts hidden and is otherwise only
/// summoned by the hotkey or tray, so the UI calls this on first launch to
/// put the setup flow in front of the user.
#[tauri::command]
pub async fn show_main_window(app: AppHandle) -> Result<(), String> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "main window not found".to_string())?;
    crate::entrance::note_show();
    crate::window_placement::position_before_show(&window);
    window.show().map_err(|e| e.to_string())?;
    window.set_focus().map_err(|e| e.to_string())?;
    Ok(())
}

/// Read the clipboard once and discard the result, so an OS that gates
/// clipboard access asks for permission while the setup flow explains why.
/// An empty or non-text clipboard is not an error here.
#[tauri::command]
pub async fn request_clipboard_access() -> Result<(), String> {
    tokio::task::spawn_blocking(|| {
        let mut clipboard =
            arboard::Clipboard::new().map_err(|e| format!("Failed to open clipboard: {e}"))?;
        let _ = clipboard.get_text();
        Ok::<(), String>(())
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

/// Address the crash popup's report email goes to.
const CRASH_REPORT_ADDRESS: &str = "synapt.reports@aatish.io";

/// How much of the crash log goes into the report. Reports are appended, so
/// the tail holds the newest crash, and a mailto URL much longer than this
/// once encoded is cut off by some mail clients.
const CRASH_REPORT_MAX_CHARS: usize = 2000;

/// A crash log left by a previous session, as shown in the crash popup.
#[derive(serde::Serialize)]
pub struct CrashReport {
    pub path: String,
    pub content: String,
    pub version: String,
    pub os: String,
}

/// The crash log left by a previous session, or None when there is none.
#[tauri::command]
pub async fn check_crash_log() -> Result<Option<CrashReport>, String> {
    let Some(path) = crate::crash::log_path().filter(|p| p.is_file()) else {
        return Ok(None);
    };
    let content = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    if content.trim().is_empty() {
        return Ok(None);
    }
    Ok(Some(CrashReport {
        path: path.to_string_lossy().to_string(),
        content: tail_chars(&content, CRASH_REPORT_MAX_CHARS),
        version: env!("CARGO_PKG_VERSION").to_string(),
        os: os_label(),
    }))
}

/// Delete the crash log once the user has sent or dismissed it, so the popup
/// does not come back on the next launch.
#[tauri::command]
pub async fn dismiss_crash_log() -> Result<(), String> {
    let Some(path) = crate::crash::log_path() else {
        return Ok(());
    };
    match std::fs::remove_file(&path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

/// Open the user's email client with a crash report addressed and filled in.
///
/// Nothing is sent from here: the user reviews the draft and sends it, or not.
#[tauri::command]
pub async fn open_crash_report_email(content: String, app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    app.opener()
        .open_url(crash_report_mailto(&content), None::<&str>)
        .map_err(|e| e.to_string())
}

/// Build the mailto: URL for a crash report with `content` as its details.
fn crash_report_mailto(content: &str) -> String {
    crash_report_mailto_for(content, &crate::build_info::current())
}

/// [`crash_report_mailto`] for a given build, so tests can pass a label.
fn crash_report_mailto_for(content: &str, build: &crate::build_info::BuildLabel) -> String {
    let app = crate::crash::APP_NAME;
    let version = env!("CARGO_PKG_VERSION");
    let os = os_label();
    let content = tail_chars(content, CRASH_REPORT_MAX_CHARS);
    let (subject_build, body_build) = match (build.label.as_deref(), build.summary()) {
        (Some(label), Some(summary)) => (format!(" ({label})"), format!(" ({summary})")),
        _ => (String::new(), String::new()),
    };
    let subject = format!("Crash report - {app} v{version}{subject_build} - {os}");
    let body = format!(
        "Hi,\n\nI encountered a crash in {app} v{version}{body_build} on {os}.\n\n\
         Crash details:\n\n{content}\n\n---\n\
         This report was generated automatically from the crash log."
    );
    // RFC 6068 wants CRLF line breaks in a mailto body.
    let body = body.replace("\r\n", "\n").replace('\n', "\r\n");
    format!(
        "mailto:{CRASH_REPORT_ADDRESS}?subject={}&body={}",
        urlencoding::encode(&subject),
        urlencoding::encode(&body),
    )
}

/// Operating system and architecture, e.g. "macos aarch64".
fn os_label() -> String {
    format!("{} {}", std::env::consts::OS, std::env::consts::ARCH)
}

/// The last `max` characters of `s`.
fn tail_chars(s: &str, max: usize) -> String {
    let skip = s.chars().count().saturating_sub(max);
    s.chars().skip(skip).collect()
}

/// Version of the running build.
///
/// Served from the binary so the UI never carries a copy that can drift from
/// Cargo.toml and tauri.conf.json.
#[tauri::command]
pub fn get_app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

/// Test build label and source commit embedded at compile time. Separate
/// from [`get_app_version`] so the update check and What's New never see it.
#[tauri::command]
pub fn get_build_label() -> crate::build_info::BuildLabel {
    crate::build_info::current()
}

/// Settings key holding the last version whose What's New the user has seen.
const LAST_SEEN_VERSION_KEY: &str = "last_seen_version";

/// One release entry from the bundled whatsnew.json.
#[derive(serde::Serialize, serde::Deserialize)]
pub struct VersionEntry {
    /// Version number without the leading "v".
    pub version: String,
    /// Release date as YYYY-MM-DD, or None for versions that were never published.
    pub date: Option<String>,
    /// One-sentence summary of the release.
    pub headline: String,
    /// Up to six user-facing highlights, most important first.
    pub highlights: Vec<String>,
    /// Optional thing the card offers to show, such as `quickpaste_tutorial`.
    /// Older files have none, and the app ignores values it does not know.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub action: Option<String>,
}

#[derive(serde::Deserialize)]
struct WhatsNewFile {
    versions: Vec<VersionEntry>,
}

/// Parse whatsnew.json into its version list, newest first.
fn parse_whats_new(raw: &str) -> Result<Vec<VersionEntry>, String> {
    serde_json::from_str::<WhatsNewFile>(raw)
        .map(|file| file.versions)
        .map_err(|e| format!("invalid whatsnew.json: {e}"))
}

/// Read the release history bundled with the app, newest first.
///
/// Returns every version; the frontend decides which entries are unseen.
#[tauri::command]
pub async fn get_whats_new(app: tauri::AppHandle) -> Result<Vec<VersionEntry>, String> {
    use tauri::Manager;
    let path = app
        .path()
        .resource_dir()
        .map_err(|e| e.to_string())?
        .join("whatsnew.json");
    let raw = tokio::fs::read_to_string(&path)
        .await
        .map_err(|e| format!("failed to read {}: {e}", path.display()))?;
    parse_whats_new(&raw)
}

/// Get the last version whose What's New the user has seen, if any.
#[tauri::command]
pub async fn get_last_seen_version(
    state: tauri::State<'_, crate::AppState>,
) -> Result<Option<String>, String> {
    state
        .db
        .get_setting(LAST_SEEN_VERSION_KEY)
        .await
        .map_err(|e| e.to_string())
}

/// Record that the user has seen What's New for `version`.
#[tauri::command]
pub async fn set_last_seen_version(
    version: String,
    state: tauri::State<'_, crate::AppState>,
) -> Result<(), String> {
    state
        .db
        .set_setting(LAST_SEEN_VERSION_KEY, &version)
        .await
        .map_err(|e| e.to_string())
}

/// Full release history, opened by "See all changes" in the What's New modal.
const CHANGELOG_URL: &str = "https://github.com/aatishbagal/synapt-clip/blob/main/CHANGELOG.md";

/// Open the full changelog in the default browser.
#[tauri::command]
pub async fn open_changelog(app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    app.opener()
        .open_url(CHANGELOG_URL, None::<&str>)
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod whats_new_tests {
    use super::parse_whats_new;

    #[test]
    fn bundled_whatsnew_json_is_valid() {
        let versions = parse_whats_new(include_str!("../../whatsnew.json")).unwrap();
        assert!(!versions.is_empty());
        assert_eq!(versions[0].version, env!("CARGO_PKG_VERSION"));
        for v in &versions {
            assert!(v.highlights.len() <= 6, "{} has more than 6 highlights", v.version);
        }
    }

    #[test]
    fn action_is_optional() {
        let without = parse_whats_new(
            r#"{"versions":[{"version":"0.6.2","date":null,"headline":"h","highlights":["a"]}]}"#,
        )
        .unwrap();
        assert_eq!(without[0].action, None);
        let with = parse_whats_new(
            r#"{"versions":[{"version":"0.7.0","date":null,"headline":"h","action":"quickpaste_tutorial","highlights":[]}]}"#,
        )
        .unwrap();
        assert_eq!(with[0].action.as_deref(), Some("quickpaste_tutorial"));
        // A value this version does not know still parses; the card shows no button.
        let unknown = parse_whats_new(
            r#"{"versions":[{"version":"0.8.0","date":null,"headline":"h","action":"later","highlights":[]}]}"#,
        )
        .unwrap();
        assert_eq!(unknown[0].action.as_deref(), Some("later"));
    }

    #[test]
    fn missing_action_is_not_sent_to_the_ui() {
        let versions = parse_whats_new(
            r#"{"versions":[{"version":"0.6.2","date":null,"headline":"h","highlights":[]}]}"#,
        )
        .unwrap();
        let json = serde_json::to_string(&versions[0]).unwrap_or_default();
        assert!(!json.contains("action"), "{json}");
    }

    #[test]
    fn rejects_missing_versions_field() {
        assert!(parse_whats_new("{}").is_err());
    }
}

// Keep startup results available when Settings opens after the event was emitted.
static CORE_UPDATE_STATUS: std::sync::Mutex<Option<synapt_core::updates::CoreUpdateStatus>> =
    std::sync::Mutex::new(None);

/// Return bundled core compatibility and the last remote check, if any.
#[tauri::command]
pub fn get_core_update_status() -> synapt_core::updates::CoreUpdateStatus {
    CORE_UPDATE_STATUS.lock().ok().and_then(|status| status.clone()).unwrap_or_else(|| {
        synapt_core::updates::bundled_status(
            env!("CARGO_PKG_NAME"), env!("CARGO_PKG_VERSION"), env!("SYNAPT_CORE_REQUIREMENT"),
        )
    })
}

/// Check core releases separately from app updates, preserving app-update availability on failure.
#[tauri::command]
pub async fn check_core_update() -> synapt_core::updates::CoreUpdateStatus {
    let status = synapt_core::updates::check_for_update(
        env!("CARGO_PKG_NAME"), env!("CARGO_PKG_VERSION"), env!("SYNAPT_CORE_REQUIREMENT"),
    ).await;
    if let Ok(mut cached) = CORE_UPDATE_STATUS.lock() {
        *cached = Some(status.clone());
    }
    status
}

/// Whether automatic update checks are enabled. Defaults to true when unset.
pub async fn auto_update_enabled(db: &crate::storage::Db) -> bool {
    db.get_setting("auto_update_check").await.ok().flatten().as_deref() != Some("false")
}

/// Run the automatic update check (at startup, then about once a day) when
/// the setting allows it and the cached result is old enough.
///
/// The check emits `update-available`, so an open Settings window and the home
/// screen notice show the result without the user asking.
pub async fn run_auto_update_check(app: &AppHandle, db: &crate::storage::Db) {
    let enabled = auto_update_enabled(db).await;
    if !crate::updates::auto_check_due(enabled, crate::updates::last_success(), crate::updates::now()) {
        tracing::debug!(enabled, "automatic update check not due");
        return;
    }
    let ((app_update, _), core_update) = tokio::join!(check_and_record(app), check_core_update());
    if let Some(error) = &core_update.check_error {
        tracing::warn!("core update check failed: {error}");
    }
    if let Err(error) = app.emit("core-update-status", &core_update) {
        tracing::warn!("could not emit core-update-status: {error}");
    }
    match app_update {
        Ok(Some(info)) => {
            tracing::info!("update available: v{}", info.version);
        }
        Ok(None) => tracing::info!("update check: already up to date"),
        Err(e) => tracing::warn!("update check failed: {e}"),
    }
}

use crate::updates::UpdateInfo;

/// Ask the update endpoint for a newer version, returning None when already
/// up to date. Does not touch the cache; see [`check_and_record`].
async fn fetch_update(app: &AppHandle) -> Result<Option<UpdateInfo>, String> {
    use tauri_plugin_updater::UpdaterExt;

    // One line per network check, so cached reads can be told apart in logs.
    tracing::info!("update check: contacting the update endpoint");
    let update = app
        .updater()
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|e| e.to_string())?;

    Ok(update.map(|u| UpdateInfo {
        version: u.version.clone(),
        current: u.current_version.clone(),
        notes: u.body.clone().unwrap_or_default(),
    }))
}

/// Check for an update, store the result in the shared cache, and emit
/// `update-available` when one is found. Every check goes through here so the
/// startup, daily and manual checks all leave the same cached result. The flag
/// is true the first time a version is found.
async fn check_and_record(app: &AppHandle) -> (Result<Option<UpdateInfo>, String>, bool) {
    let result = fetch_update(app).await;
    let newly_found = crate::updates::record(&result);
    if let Ok(Some(info)) = &result {
        if let Err(e) = app.emit("update-available", info) {
            tracing::warn!("could not emit update-available: {e}");
        }
    }
    (result, newly_found)
}

/// Check the update endpoint now, returning None when already up to date. The
/// Settings "Check for updates" button calls this, so it always goes to the
/// network; the result also refreshes the cache.
#[tauri::command]
pub async fn check_for_update(app: AppHandle) -> Result<Option<UpdateInfo>, String> {
    check_and_record(&app).await.0
}

/// The cached update check result. Makes no network call.
#[tauri::command]
pub fn get_update_status() -> crate::updates::UpdateStatus {
    crate::updates::current_status()
}

/// Relaunch the app so a setting that is only read at startup (experimental_ui)
/// takes effect. request_restart goes through the event loop, so RunEvent::Exit
/// and plugin cleanup run before the new process starts, and the command can
/// return instead of parking a runtime thread the way restart() does off the
/// main thread. The restart exit code is not blocked by the ExitRequested guard.
#[tauri::command]
pub fn restart_app(app: AppHandle) {
    tracing::info!("restart requested from Settings");
    app.request_restart();
}

/// Download and install the available update, then restart into it.
///
/// Re-checks rather than taking a handle from [`check_for_update`], since the
/// plugin's update handle is not `Send` across the command boundary.
#[tauri::command]
pub async fn install_update(app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_updater::UpdaterExt;

    let update = app
        .updater()
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|e| e.to_string())?;

    match update {
        Some(update) => {
            update
                .download_and_install(|_chunk, _total| {}, || {})
                .await
                .map_err(|e| e.to_string())?;
            app.restart();
        }
        None => Err("no update available".to_string()),
    }
}

/// Result of queuing a clip transfer through Synapt.
#[derive(Debug, serde::Serialize)]
pub struct SendResult {
    pub transfer_id: String,
    pub status: String,
}

/// Verify the bridge is active and the target peer is currently online.
/// Pure over the bridge snapshot so it can be unit-tested without a live app.
fn ensure_peer_sendable(
    bridge: &crate::synapt::bridge::BridgeState,
    peer_id: &str,
) -> Result<(), String> {
    if !bridge.active {
        return Err("Synapt is not running".to_string());
    }
    if !bridge.peers.iter().any(|p| p.id == peer_id && p.online) {
        return Err("Peer not found or is offline".to_string());
    }
    Ok(())
}

/// POST a clip to Synapt's transfer API and map the response to a result.
async fn post_clip_to_synapt(peer_id: &str, content: &str) -> Result<SendResult, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(2))
        .build()
        .map_err(|e| e.to_string())?;

    let body = serde_json::json!({
        "peer_id": peer_id,
        "content": content,
        "content_type": "text",
    });

    let resp = client
        .post("http://127.0.0.1:57321/v1/clips/send")
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Request failed: {e}"))?;

    match resp.status().as_u16() {
        202 => {
            #[derive(serde::Deserialize)]
            struct Resp {
                transfer_id: String,
                status: String,
            }
            let r: Resp = resp
                .json()
                .await
                .map_err(|e| format!("Response parse error: {e}"))?;
            Ok(SendResult {
                transfer_id: r.transfer_id,
                status: r.status,
            })
        }
        404 => Err("Peer is no longer available".to_string()),
        422 => Err("Invalid request".to_string()),
        503 => Err("Synapt transfer service is not available".to_string()),
        s => Err(format!("Unexpected status: {s}")),
    }
}

/// Send the given clip content to a peer device via Synapt's P2P transfer layer.
#[tauri::command]
pub async fn send_clip_to_peer(
    peer_id: String,
    content: String,
    state: State<'_, AppState>,
) -> Result<SendResult, String> {
    {
        let guard = state
            .bridge_state
            .read()
            .map_err(|_| "Bridge state unavailable".to_string())?;
        ensure_peer_sendable(&guard, &peer_id)?;
    }
    post_clip_to_synapt(&peer_id, &content).await
}

/// Send the most recent locally captured clip to a peer device.
#[tauri::command]
pub async fn send_latest_clip_to_peer(
    peer_id: String,
    state: State<'_, AppState>,
) -> Result<SendResult, String> {
    {
        let guard = state
            .bridge_state
            .read()
            .map_err(|_| "Bridge state unavailable".to_string())?;
        ensure_peer_sendable(&guard, &peer_id)?;
    }
    let content = state
        .db
        .get_latest_clip_content()
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "No clips to send".to_string())?;
    post_clip_to_synapt(&peer_id, &content).await
}

/// Return the current Synapt bridge state for the frontend.
#[tauri::command]
pub fn get_bridge_state(
    state: State<'_, AppState>,
) -> crate::synapt::bridge::BridgeState {
    match state.bridge_state.read() {
        Ok(guard) => guard.clone(),
        Err(poisoned) => poisoned.into_inner().clone(),
    }
}

/// Force an immediate peer fetch from Synapt, outside the polling loop.
#[tauri::command]
pub async fn refresh_bridge_peers(
    _state: State<'_, AppState>,
) -> Result<Vec<crate::synapt::bridge::SynaptPeer>, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(2))
        .build()
        .map_err(|e| e.to_string())?;
    let resp = client
        .get("http://127.0.0.1:57321/v1/peers")
        .send()
        .await
        .map_err(|e| e.to_string())?;
    #[derive(serde::Deserialize)]
    struct R {
        peers: Vec<crate::synapt::bridge::SynaptPeer>,
    }
    let body: R = resp.json().await.map_err(|e| e.to_string())?;
    Ok(body.peers)
}

/// The name Synapt's peer list gives a device, for logs.
fn bridge_peer_name(state: &AppState, peer_id: &str) -> Option<String> {
    let guard = match state.bridge_state.read() {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
    };
    guard.peers.iter().find(|p| p.id == peer_id).map(|p| p.name.clone())
}

/// Fetch another device's recent clips through Synapt. On success the result
/// replaces that device's cached snapshot.
#[tauri::command]
pub async fn browse_peer_clips(
    state: State<'_, AppState>,
    peer_id: String,
    limit: Option<usize>,
    query: Option<String>,
) -> Result<crate::synapt::remote::PeerSnapshot, crate::synapt::remote::RemoteClipError> {
    use crate::synapt::remote::{browse, BROWSE_TIMEOUT, SYNAPT_API};
    let name = bridge_peer_name(&state, &peer_id);
    browse(
        &state.remote_clips,
        SYNAPT_API,
        &peer_id,
        limit,
        query.as_deref(),
        BROWSE_TIMEOUT,
        name.as_deref(),
    )
    .await
}

/// The last snapshot fetched from a device, without any network call.
#[tauri::command]
pub fn get_cached_peer_clips(
    state: State<'_, AppState>,
    peer_id: String,
) -> Option<crate::synapt::remote::PeerSnapshot> {
    state.remote_clips.get(&peer_id)
}

/// Copy a clip from a device's cached snapshot to the local clipboard.
#[tauri::command]
pub async fn copy_remote_clip(
    state: State<'_, AppState>,
    peer_id: String,
    clip_id: i64,
) -> Result<(), crate::synapt::remote::RemoteClipError> {
    crate::synapt::remote::copy_remote_clip(
        &state.remote_clips,
        &state.clipboard_writer,
        &peer_id,
        clip_id,
    )
    .await
}

/// The full stored text of one clip, for the edit pane. List results may be
/// trimmed, so the pane reads the text here.
#[tauri::command]
pub async fn get_clip_content(
    pipeline: State<'_, crate::clipboard::pipeline::Pipeline>,
    id: i64,
) -> Result<String, crate::edit::ClipEditError> {
    crate::edit::clip_content(&pipeline, id).await
}

/// Save an edited clip as a new entry, optionally copying it. The original
/// clip is left as it was.
#[tauri::command]
pub async fn save_edited_clip(
    state: State<'_, AppState>,
    pipeline: State<'_, crate::clipboard::pipeline::Pipeline>,
    original_id: i64,
    content: String,
    copy_to_clipboard: bool,
) -> Result<crate::edit::SaveEditResult, crate::edit::ClipEditError> {
    crate::edit::save_edited_clip(
        &pipeline,
        &state.clipboard_writer,
        original_id,
        content,
        copy_to_clipboard,
    )
    .await
}

/// Whether the panel can open on the screen with the cursor in this session:
/// unsupported, with a short reason, on native Wayland.
#[tauri::command]
pub fn get_window_placement_support() -> crate::window_placement::PlacementSupport {
    crate::window_placement::current_support()
}

/// Return the effective shortcut binding and any backend failure.
#[tauri::command]
pub fn get_hotkey_info(app: tauri::AppHandle) -> crate::hotkey::HotkeyInfo {
    crate::hotkey::info(&app)
}

/// Configure a Wayland shortcut through the desktop's consent interface.
#[tauri::command]
pub async fn configure_hotkey(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
) -> Result<(), String> {
    let hotkey = state.db.get_setting("hotkey").await.map_err(|e| e.to_string())?
        .unwrap_or_else(|| crate::hotkey::DEFAULT_HOTKEY.to_string());
    crate::hotkey::configure(&app, &hotkey).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::synapt::bridge::{BridgeState, SynaptPeer};

    fn online_peer(id: &str) -> SynaptPeer {
        SynaptPeer {
            id: id.to_string(),
            name: "device".to_string(),
            ip: "192.168.1.10".to_string(),
            port: 54321,
            online: true,
            last_seen: "2025-03-14T10:22:00Z".to_string(),
        }
    }

    #[test]
    fn send_rejected_when_bridge_inactive() {
        let bridge = BridgeState::inactive();
        let err = ensure_peer_sendable(&bridge, "peer-1").expect_err("should reject");
        assert_eq!(err, "Synapt is not running");
    }

    #[test]
    fn send_rejected_when_peer_not_present() {
        let bridge = BridgeState {
            active: true,
            peers: vec![online_peer("peer-1")],
            api_version: Some("1".to_string()),
        };
        let err = ensure_peer_sendable(&bridge, "peer-unknown").expect_err("should reject");
        assert_eq!(err, "Peer not found or is offline");
    }

    #[test]
    fn send_rejected_when_peer_offline() {
        let mut peer = online_peer("peer-1");
        peer.online = false;
        let bridge = BridgeState {
            active: true,
            peers: vec![peer],
            api_version: Some("1".to_string()),
        };
        let err = ensure_peer_sendable(&bridge, "peer-1").expect_err("should reject");
        assert_eq!(err, "Peer not found or is offline");
    }

    #[test]
    fn send_allowed_for_online_peer() {
        let bridge = BridgeState {
            active: true,
            peers: vec![online_peer("peer-1")],
            api_version: Some("1".to_string()),
        };
        assert!(ensure_peer_sendable(&bridge, "peer-1").is_ok());
    }

    #[test]
    fn send_result_serialises() {
        let r = SendResult {
            transfer_id: "transfer-9".to_string(),
            status: "queued".to_string(),
        };
        let json = serde_json::to_value(&r).expect("serialise");
        assert_eq!(json["transfer_id"], "transfer-9");
        assert_eq!(json["status"], "queued");
    }

    #[test]
    fn onboarding_pending_until_marked_true() {
        assert!(onboarding_pending(None));
        assert!(onboarding_pending(Some("false")));
        assert!(!onboarding_pending(Some("true")));
    }

    #[test]
    fn tail_chars_keeps_the_newest_end_of_the_log() {
        assert_eq!(tail_chars("first\nsecond", 6), "second");
        assert_eq!(tail_chars("short", 100), "short");
    }

    #[test]
    fn crash_report_mailto_encodes_content_into_the_body() {
        let url = crash_report_mailto("a & b ?subject=x");
        assert!(url.starts_with("mailto:synapt.reports@aatish.io?subject="));
        // Reserved characters in the log must not open new query parameters.
        assert_eq!(url.matches('&').count(), 1);
        assert!(url.contains("a%20%26%20b%20%3Fsubject%3Dx"));
        assert!(url.contains(crate::crash::APP_NAME));
    }

    #[test]
    fn crash_report_mailto_names_the_test_build_only_when_labelled() {
        let none = crate::build_info::build_label(None, Some("a1b2c3d"), false);
        let url = crash_report_mailto_for("x", &none);
        assert!(!url.contains("test%20build"));

        let labelled = crate::build_info::build_label(Some("0.7.0-beta.1"), Some("a1b2c3d"), true);
        let url = crash_report_mailto_for("x", &labelled);
        let (subject, body) = url.split_once("&body=").unwrap();
        assert!(subject.contains("%280.7.0-beta.1%29"));
        assert!(body.contains("test%20build%200.7.0-beta.1%2C%20commit%20a1b2c3d%20with%20uncommitted%20changes"));
    }
}
