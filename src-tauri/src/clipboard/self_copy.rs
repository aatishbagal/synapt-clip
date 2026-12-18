//! Copies SynaptClip makes itself, and keeping the watcher from recording them.
//!
//! Every capture backend (arboard polling, wl-paste, the GNOME extension file)
//! reports any clipboard change, including the ones this app causes when the
//! user copies an existing clip. [`copy_text`] notes the text in a
//! [`SelfCopyGuard`] just before writing it, and the capture consumer drops the
//! first matching capture that arrives within [`SELF_COPY_WINDOW`]. The note is
//! kept in memory only.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// How long a self-made copy waits to be matched by a capture. Generous enough
/// for the 500 ms arboard poll and the GNOME extension's file write.
pub const SELF_COPY_WINDOW: Duration = Duration::from_secs(5);

/// Most pending self-made copies remembered at once.
const MAX_PENDING: usize = 4;

/// Writes text to the system clipboard. Swapped for a recorder in tests so they
/// never touch the real clipboard.
pub type ClipboardWriter =
    Arc<dyn Fn(String) -> Result<(), String> + Send + Sync + 'static>;

/// Remembers text the app put on the clipboard so it is not captured again.
#[derive(Default)]
pub struct SelfCopyGuard {
    pending: Mutex<Vec<(String, Instant)>>,
}

/// Whether a captured text is the same clip as one the app wrote. wl-paste
/// output is trimmed before it reaches the consumer, so trimmed text counts.
fn same_text(captured: &str, expected: &str) -> bool {
    captured == expected || captured.trim() == expected.trim()
}

impl SelfCopyGuard {
    /// Create an empty guard.
    pub fn new() -> Self {
        Self::default()
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Vec<(String, Instant)>> {
        self.pending.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Note that the app is about to put `text` on the clipboard.
    pub fn note(&self, text: &str) {
        self.note_at(text, Instant::now());
    }

    fn note_at(&self, text: &str, now: Instant) {
        let mut pending = self.lock();
        pending.retain(|(_, at)| now.duration_since(*at) < SELF_COPY_WINDOW);
        if pending.len() >= MAX_PENDING {
            pending.remove(0);
        }
        pending.push((text.to_string(), now));
    }

    /// Forget a noted copy, used when the clipboard write failed.
    pub fn cancel(&self, text: &str) {
        let mut pending = self.lock();
        if let Some(index) = pending.iter().rposition(|(t, _)| t == text) {
            pending.remove(index);
        }
    }

    /// Whether `captured` is a copy the app made. A match is used up, so the
    /// same text copied again later by the user is recorded normally.
    pub fn take_if_self_copy(&self, captured: &str) -> bool {
        self.take_at(captured, Instant::now())
    }

    fn take_at(&self, captured: &str, now: Instant) -> bool {
        let mut pending = self.lock();
        pending.retain(|(_, at)| now.duration_since(*at) < SELF_COPY_WINDOW);
        match pending.iter().position(|(t, _)| same_text(captured, t)) {
            Some(index) => {
                pending.remove(index);
                true
            }
            None => false,
        }
    }
}

/// The real system clipboard, written on a blocking worker by [`copy_text`].
pub fn system_clipboard_writer() -> ClipboardWriter {
    Arc::new(|text: String| {
        let mut clipboard =
            arboard::Clipboard::new().map_err(|e| format!("Failed to open clipboard: {e}"))?;
        clipboard
            .set_text(text)
            .map_err(|e| format!("Failed to set clipboard: {e}"))
    })
}

/// Put text on the clipboard as an app-initiated copy that the watcher skips.
pub async fn copy_text(
    guard: &SelfCopyGuard,
    writer: &ClipboardWriter,
    text: String,
) -> Result<(), String> {
    guard.note(&text);
    let write = Arc::clone(writer);
    let sent = text.clone();
    let result = tokio::task::spawn_blocking(move || write(sent))
        .await
        .map_err(|e| format!("Task join error: {e}"))
        .and_then(|r| r);
    if result.is_err() {
        guard.cancel(&text);
    }
    result
}

/// Put text on the clipboard as if the user copied it, so the watcher records
/// it as a normal entry. Used for clips copied from another device.
pub async fn copy_text_unguarded(writer: &ClipboardWriter, text: String) -> Result<(), String> {
    let write = Arc::clone(writer);
    tokio::task::spawn_blocking(move || write(text))
        .await
        .map_err(|e| format!("Task join error: {e}"))
        .and_then(|r| r)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn noted_copy_is_skipped_once() {
        let guard = SelfCopyGuard::new();
        guard.note("hello");
        assert!(guard.take_if_self_copy("hello"));
        assert!(!guard.take_if_self_copy("hello"));
    }

    #[test]
    fn other_text_is_not_skipped() {
        let guard = SelfCopyGuard::new();
        guard.note("hello");
        assert!(!guard.take_if_self_copy("world"));
        assert!(guard.take_if_self_copy("hello"));
    }

    #[test]
    fn trimmed_capture_matches() {
        let guard = SelfCopyGuard::new();
        guard.note("  padded text\n");
        assert!(guard.take_if_self_copy("padded text"));
    }

    #[test]
    fn expired_copy_is_not_skipped() {
        let guard = SelfCopyGuard::new();
        let start = Instant::now();
        guard.note_at("old", start);
        assert!(!guard.take_at("old", start + SELF_COPY_WINDOW + Duration::from_millis(1)));
    }

    #[test]
    fn pending_list_is_capped() {
        let guard = SelfCopyGuard::new();
        for i in 0..(MAX_PENDING + 2) {
            guard.note(&format!("clip {i}"));
        }
        assert!(!guard.take_if_self_copy("clip 0"));
        assert!(guard.take_if_self_copy(&format!("clip {}", MAX_PENDING + 1)));
    }

    #[test]
    fn cancel_forgets_the_copy() {
        let guard = SelfCopyGuard::new();
        guard.note("x");
        guard.cancel("x");
        assert!(!guard.take_if_self_copy("x"));
    }

    #[tokio::test]
    async fn failed_write_does_not_leave_a_note() {
        let guard = SelfCopyGuard::new();
        let writer: ClipboardWriter = Arc::new(|_| Err("no clipboard".to_string()));
        assert!(copy_text(&guard, &writer, "text".to_string()).await.is_err());
        assert!(!guard.take_if_self_copy("text"));
    }
}
