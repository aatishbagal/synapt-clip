//! Quick Paste practice: while the tutorial is open in a focused window, a
//! press of the Quick Paste shortcut is sent to that window instead of opening
//! Quick Paste.
//!
//! Nothing is unregistered. The shortcut stays bound with the OS or the desktop
//! portal the whole time; only where a press goes changes. That works the same
//! on every path (the portal cannot release a binding), and there is nothing to
//! restore: when practice ends, by any route, presses go to Quick Paste again.
//! The state lives in memory only, so a crash or quit ends it too.
//!
//! Every way out ends practice:
//! - the tutorial closes (Close, Escape, Done) or unmounts: `stop`
//! - its window loses focus: presses fall through while it is unfocused
//! - its window hides or closes: `end_for_window`
//! - nothing renews it for [`PRACTICE_TIMEOUT`]: it expires on its own
//!
//! The practice strip (`practice_strip`) is hidden on every one of those exits.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

/// Event sent to the practising window for each shortcut press.
pub const PRESS_EVENT: &str = "quickpaste-practice:press";

/// How long practice lasts without being renewed. The tutorial renews it every
/// minute while it is open, so this only matters when the page stops talking.
pub const PRACTICE_TIMEOUT: Duration = Duration::from_secs(180);

/// One practice session: which window gets the presses, and until when.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Session {
    owner: String,
    until: Instant,
}

/// Where a press of the Quick Paste shortcut goes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Route {
    /// Open the real Quick Paste.
    QuickPaste,
    /// Send it to the practising window with this label.
    Practice(String),
}

/// What ended a practice session, for the log.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Ended {
    /// It was still running and has now stopped.
    Stopped,
    /// It had already run out and nobody renewed it.
    TimedOut,
    /// There was nothing to stop.
    NotRunning,
}

/// Practice state, kept free of Tauri so every exit path can be tested.
#[derive(Debug, Default)]
pub struct Practice {
    session: Option<Session>,
}

impl Practice {
    /// Start or renew practice for `owner`. A different window takes over.
    pub fn start(&mut self, owner: &str, now: Instant) {
        self.session = Some(Session { owner: owner.to_string(), until: now + PRACTICE_TIMEOUT });
    }

    /// Stop practice if `owner` holds it.
    pub fn stop(&mut self, owner: &str, now: Instant) -> Ended {
        match &self.session {
            Some(s) if s.owner == owner => {
                let ended = if now >= s.until { Ended::TimedOut } else { Ended::Stopped };
                self.session = None;
                ended
            }
            _ => Ended::NotRunning,
        }
    }

    /// Where a press goes. `focused` says whether a window label has focus.
    /// An expired session is dropped here and reported as timed out.
    pub fn route(&mut self, now: Instant, focused: impl Fn(&str) -> bool) -> (Route, Option<Ended>) {
        let Some(session) = &self.session else {
            return (Route::QuickPaste, None);
        };
        if now >= session.until {
            self.session = None;
            return (Route::QuickPaste, Some(Ended::TimedOut));
        }
        if focused(&session.owner) {
            (Route::Practice(session.owner.clone()), None)
        } else {
            (Route::QuickPaste, None)
        }
    }

    /// Whether practice is running for any window.
    pub fn is_running(&self, now: Instant) -> bool {
        self.session.as_ref().is_some_and(|s| now < s.until)
    }

    /// The window practice is running for, if it has not run out.
    pub fn owner(&self, now: Instant) -> Option<String> {
        self.session.as_ref().filter(|s| now < s.until).map(|s| s.owner.clone())
    }
}

fn state() -> &'static Mutex<Practice> {
    static STATE: Mutex<Practice> = Mutex::new(Practice { session: None });
    &STATE
}

fn with_state<T>(f: impl FnOnce(&mut Practice) -> T) -> T {
    f(&mut state().lock().unwrap_or_else(|p| p.into_inner()))
}

fn log_end(owner: &str, ended: Ended) {
    match ended {
        Ended::Stopped => tracing::debug!("practice: ended for the {owner} window"),
        Ended::TimedOut => tracing::warn!(
            "practice: the {owner} window stopped renewing Quick Paste practice; the shortcut opens Quick Paste again"
        ),
        Ended::NotRunning => {}
    }
}

/// Start or renew practice for the window labelled `owner`. The practice strip
/// window is created then, so it is ready before the first press.
pub fn start(app: &AppHandle, owner: &str) {
    let renewed = with_state(|p| {
        let running = p.is_running(Instant::now());
        p.start(owner, Instant::now());
        running
    });
    if !renewed {
        tracing::debug!("practice: started for the {owner} window");
        if let Err(e) = crate::practice_strip::ensure(app) {
            tracing::warn!("practice: {e}");
        }
    }
}

/// Stop practice for the window labelled `owner`, hiding the practice strip.
pub fn stop(app: &AppHandle, owner: &str) {
    let ended = with_state(|p| p.stop(owner, Instant::now()));
    if ended != Ended::NotRunning {
        crate::practice_strip::hide(app);
    }
    log_end(owner, ended);
}

/// End practice because the window labelled `owner` was hidden or closed.
pub fn end_for_window(app: &AppHandle, owner: &str) {
    stop(app, owner);
}

/// Whether practice is running for the window labelled `owner`.
pub fn is_running_for(owner: &str) -> bool {
    with_state(|p| p.owner(Instant::now()) == Some(owner.to_string()))
}

/// Where a press of the Quick Paste shortcut goes right now.
pub fn route(app: &AppHandle) -> Route {
    let focused = |label: &str| {
        app.get_webview_window(label)
            .and_then(|w| w.is_focused().ok())
            .unwrap_or(false)
    };
    let (route, ended) = with_state(|p| p.route(Instant::now(), focused));
    if ended == Some(Ended::TimedOut) {
        crate::practice_strip::hide(app);
        log_end("practising", Ended::TimedOut);
    }
    route
}

/// What the practising window is told about a press.
#[derive(Debug, Clone, Serialize)]
pub struct PracticePress {
    /// Whether the shortcut's modifiers were still down, as Quick Paste reads it.
    pub held: crate::picker::HeldState,
}

/// Send a press to the practising window.
pub fn forward(app: &AppHandle, owner: &str) {
    let held = crate::picker::held_state(crate::platform::paste::modifiers_held());
    if let Err(e) = app.emit_to(owner, PRESS_EVENT, PracticePress { held }) {
        tracing::debug!("practice: could not send the press: {e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn focused_main(label: &str) -> bool {
        label == "main"
    }

    #[test]
    fn without_practice_presses_open_quick_paste() {
        let mut p = Practice::default();
        assert_eq!(p.route(Instant::now(), |_| true), (Route::QuickPaste, None));
    }

    #[test]
    fn practice_takes_presses_only_while_its_window_is_focused() {
        let now = Instant::now();
        let mut p = Practice::default();
        p.start("main", now);
        assert_eq!(p.route(now, focused_main).0, Route::Practice("main".into()));
        // Another app in front: the real shortcut works.
        assert_eq!(p.route(now, |_| false).0, Route::QuickPaste);
        // Focus back: practice again, nothing to restore.
        assert_eq!(p.route(now, focused_main).0, Route::Practice("main".into()));
    }

    #[test]
    fn stopping_restores_the_real_shortcut() {
        let now = Instant::now();
        let mut p = Practice::default();
        p.start("settings", now);
        assert_eq!(p.stop("settings", now), Ended::Stopped);
        assert_eq!(p.route(now, |_| true).0, Route::QuickPaste);
        assert_eq!(p.stop("settings", now), Ended::NotRunning);
    }

    #[test]
    fn hiding_another_window_leaves_practice_alone() {
        let now = Instant::now();
        let mut p = Practice::default();
        p.start("settings", now);
        assert_eq!(p.stop("main", now), Ended::NotRunning);
        assert!(p.is_running(now));
    }

    #[test]
    fn an_unrenewed_session_times_out() {
        let start = Instant::now();
        let mut p = Practice::default();
        p.start("main", start);
        let later = start + PRACTICE_TIMEOUT;
        assert_eq!(p.route(later, |_| true), (Route::QuickPaste, Some(Ended::TimedOut)));
        assert!(!p.is_running(later));
        assert_eq!(p.route(later, |_| true), (Route::QuickPaste, None));
    }

    #[test]
    fn renewing_pushes_the_timeout_back() {
        let start = Instant::now();
        let mut p = Practice::default();
        p.start("main", start);
        let renewed = start + Duration::from_secs(60);
        p.start("main", renewed);
        let after_first_deadline = start + PRACTICE_TIMEOUT + Duration::from_secs(1);
        assert_eq!(p.route(after_first_deadline, focused_main).0, Route::Practice("main".into()));
    }

    #[test]
    fn a_late_stop_is_reported_as_a_timeout() {
        let start = Instant::now();
        let mut p = Practice::default();
        p.start("main", start);
        assert_eq!(p.stop("main", start + PRACTICE_TIMEOUT), Ended::TimedOut);
    }

    #[test]
    fn the_owner_is_known_only_while_practice_runs() {
        let start = Instant::now();
        let mut p = Practice::default();
        assert_eq!(p.owner(start), None);
        p.start("settings", start);
        assert_eq!(p.owner(start), Some("settings".into()));
        assert_eq!(p.owner(start + PRACTICE_TIMEOUT), None);
    }

    #[test]
    fn a_second_window_takes_over() {
        let now = Instant::now();
        let mut p = Practice::default();
        p.start("main", now);
        p.start("settings", now);
        assert_eq!(p.route(now, |l| l == "settings").0, Route::Practice("settings".into()));
        assert_eq!(p.stop("main", now), Ended::NotRunning);
    }
}
