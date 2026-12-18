//! Editing a clip: the edit is saved as a new entry and the original is kept.

use serde::Serialize;

use crate::clipboard::pipeline::{IngestOutcome, Pipeline};
use crate::clipboard::self_copy::{copy_text, ClipboardWriter};
use crate::clipboard::NewClip;
use crate::storage::Clip;

/// Largest edited clip accepted, in bytes of UTF-8. Capture itself has no limit.
pub const MAX_EDIT_BYTES: usize = 1024 * 1024;

/// Why an edit could not be saved or a clip could not be read.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ClipEditErrorKind {
    /// The edited text is empty or only whitespace.
    EmptyContent,
    /// The edited text is over [`MAX_EDIT_BYTES`].
    TooLarge,
    /// The clip being edited no longer exists.
    OriginalNotFound,
    /// The requested clip does not exist.
    ClipNotFound,
    /// Storage failed.
    Other,
}

impl ClipEditErrorKind {
    /// The fixed user-facing message for this kind.
    pub fn message(self) -> &'static str {
        match self {
            Self::EmptyContent => "The clip is empty.",
            Self::TooLarge => "The clip is too large to save (1 MB at most).",
            Self::OriginalNotFound => "The clip you were editing no longer exists.",
            Self::ClipNotFound => "That clip no longer exists.",
            Self::Other => "Could not save the clip.",
        }
    }
}

/// A typed error the edit pane can explain.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, thiserror::Error)]
#[error("{message}")]
pub struct ClipEditError {
    /// Machine-readable kind.
    pub kind: ClipEditErrorKind,
    /// User-facing description.
    pub message: String,
}

impl From<ClipEditErrorKind> for ClipEditError {
    fn from(kind: ClipEditErrorKind) -> Self {
        Self { kind, message: kind.message().to_string() }
    }
}

/// What saving an edit did.
#[derive(Debug, Clone, Serialize)]
pub struct SaveEditResult {
    /// Whether a new entry was created.
    pub created: bool,
    /// The new entry, when one was created.
    pub clip: Option<Clip>,
    /// Whether the text was put on the clipboard.
    pub copied: bool,
}

/// Full stored content of a live clip.
pub async fn clip_content(pipeline: &Pipeline, id: i64) -> Result<String, ClipEditError> {
    match pipeline.db.get_clip_by_id(id).await {
        Ok(Some(clip)) if clip.deleted_at.is_none() => Ok(clip.content),
        Ok(_) => Err(ClipEditErrorKind::ClipNotFound.into()),
        Err(e) => {
            tracing::warn!("edit: could not read clip {id}: {e}");
            Err(ClipEditErrorKind::Other.into())
        }
    }
}

/// Check edited text before anything is stored.
fn validate(content: &str) -> Result<(), ClipEditError> {
    if content.trim().is_empty() {
        return Err(ClipEditErrorKind::EmptyContent.into());
    }
    if content.len() > MAX_EDIT_BYTES {
        return Err(ClipEditErrorKind::TooLarge.into());
    }
    Ok(())
}

/// Save `content` as a new clip edited from `original_id`, leaving the original
/// untouched. The new clip goes through the same path as a capture, so it is
/// compressed, categorised, indexed and counted against the history limit; it
/// is unpinned and carries no sender, so it can be sent to another device.
///
/// Text identical to the original (or to the newest clip, as the capture
/// duplicate check decides) creates nothing. When `copy_to_clipboard` is set,
/// the text is copied after it is stored, as an app copy the watcher skips.
pub async fn save_edited_clip(
    pipeline: &Pipeline,
    writer: &ClipboardWriter,
    original_id: i64,
    content: String,
    copy_to_clipboard: bool,
) -> Result<SaveEditResult, ClipEditError> {
    validate(&content)?;
    let original = match clip_content(pipeline, original_id).await {
        Ok(text) => text,
        Err(e) if e.kind == ClipEditErrorKind::ClipNotFound => {
            return Err(ClipEditErrorKind::OriginalNotFound.into())
        }
        Err(e) => return Err(e),
    };

    let clip = if content == original {
        None
    } else {
        let new_clip = NewClip {
            content: content.clone(),
            content_type: "text".to_string(),
            source_app: None,
        };
        match pipeline.ingest(new_clip).await {
            Ok(IngestOutcome::Inserted(clip)) => Some(*clip),
            Ok(IngestOutcome::Duplicate) => None,
            Err(e) => {
                tracing::warn!("edit: could not store the edited clip: {e}");
                return Err(ClipEditErrorKind::Other.into());
            }
        }
    };
    match &clip {
        Some(c) => tracing::info!("edit: clip {original_id} saved as clip {}", c.id),
        None => tracing::info!("edit: clip {original_id} unchanged, nothing saved"),
    }

    let copied = if copy_to_clipboard {
        match copy_text(&pipeline.self_copy, writer, content).await {
            Ok(()) => true,
            Err(e) => {
                tracing::warn!("edit: could not copy the edited clip: {e}");
                false
            }
        }
    } else {
        false
    };

    Ok(SaveEditResult { created: clip.is_some(), clip, copied })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::clipboard::pipeline::tests::{test_pipeline, text};
    use std::sync::{Arc, Mutex};

    fn recording_writer() -> (ClipboardWriter, Arc<Mutex<Vec<String>>>) {
        let copied = Arc::new(Mutex::new(Vec::new()));
        let sink = Arc::clone(&copied);
        let writer: ClipboardWriter = Arc::new(move |t: String| {
            sink.lock().expect("lock").push(t);
            Ok(())
        });
        (writer, copied)
    }

    async fn add(pipeline: &Pipeline, content: &str) -> i64 {
        match pipeline.ingest(text(content)).await.expect("ingest") {
            IngestOutcome::Inserted(c) => c.id,
            IngestOutcome::Duplicate => panic!("unexpected duplicate"),
        }
    }

    async fn newest_id(pipeline: &Pipeline) -> i64 {
        let rows = pipeline.db.get_recent_text_encoded(1).await.expect("recent");
        rows.into_iter().next().expect("one").decode().expect("decode").id
    }

    #[tokio::test]
    async fn edit_creates_a_new_entry_at_the_top_and_keeps_the_original() {
        let t = test_pipeline(500).await;
        let (writer, copied) = recording_writer();
        let original = add(&t.pipeline, "helo world").await;
        add(&t.pipeline, "something newer").await;
        let result = save_edited_clip(&t.pipeline, &writer, original, "hello world".into(), false)
            .await
            .expect("save");
        assert!(result.created);
        assert!(!result.copied);
        let new = result.clip.expect("clip");
        assert_eq!(new.content, "hello world");
        assert!(!new.pinned);
        assert_eq!(new.source_app, None);
        assert_eq!(new.sender_name, None);
        assert_eq!(newest_id(&t.pipeline).await, new.id);
        let kept = t.tmp.db.get_clip_by_id(original).await.expect("q").expect("row");
        assert_eq!(kept.content, "helo world");
        assert!(kept.deleted_at.is_none());
        assert!(copied.lock().expect("lock").is_empty());
        assert_eq!(t.events.lock().expect("lock").len(), 3, "clip:new for each entry");
    }

    #[tokio::test]
    async fn editing_a_pinned_clip_gives_an_unpinned_one() {
        let t = test_pipeline(500).await;
        let (writer, _) = recording_writer();
        let original = add(&t.pipeline, "pinned text").await;
        t.tmp.db.toggle_pin(original).await.expect("pin");
        let result = save_edited_clip(&t.pipeline, &writer, original, "pinned text v2".into(), false)
            .await
            .expect("save");
        let new = result.clip.expect("clip");
        let stored = t.tmp.db.get_clip_by_id(new.id).await.expect("q").expect("row");
        assert!(!stored.pinned);
        assert!(t.tmp.db.is_pinned(original).await.expect("q"));
    }

    #[tokio::test]
    async fn editing_a_received_clip_drops_the_sender() {
        let t = test_pipeline(500).await;
        let (writer, _) = recording_writer();
        let received = t
            .tmp
            .db
            .insert_received_clip("from laptop", "peer-1", "laptop")
            .await
            .expect("received");
        let result = save_edited_clip(&t.pipeline, &writer, received, "from laptop, edited".into(), false)
            .await
            .expect("save");
        let stored = t
            .tmp
            .db
            .get_clip_by_id(result.clip.expect("clip").id)
            .await
            .expect("q")
            .expect("row");
        assert_eq!(stored.source_app, None);
        assert_eq!(stored.sender_name, None);
        assert_eq!(stored.sender_peer_id, None);
        assert_eq!(
            t.tmp.db.get_latest_clip_content().await.expect("q").as_deref(),
            Some("from laptop, edited"),
            "eligible for send to device"
        );
    }

    #[tokio::test]
    async fn category_detection_applies_to_the_edit() {
        let t = test_pipeline(500).await;
        let (writer, _) = recording_writer();
        let original = add(&t.pipeline, "example dot com").await;
        let result = save_edited_clip(&t.pipeline, &writer, original, "https://example.com".into(), false)
            .await
            .expect("save");
        let id = result.clip.expect("clip").id;
        let stored = t.tmp.db.get_clip_by_id(id).await.expect("q").expect("row");
        assert_eq!(stored.category.as_deref(), Some("Links"));
    }

    #[tokio::test]
    async fn large_edit_is_compressed_like_a_capture() {
        let t = test_pipeline(500).await;
        let (writer, _) = recording_writer();
        let original = add(&t.pipeline, "short").await;
        let long = "abcabcabd ".repeat(500);
        let result = save_edited_clip(&t.pipeline, &writer, original, long.clone(), false)
            .await
            .expect("save");
        let stored = t
            .tmp
            .db
            .get_clip_by_id(result.clip.expect("clip").id)
            .await
            .expect("q")
            .expect("row");
        assert!(stored.was_compressed);
        assert_eq!(stored.content, long);
    }

    #[tokio::test]
    async fn unchanged_text_creates_nothing() {
        let t = test_pipeline(500).await;
        let (writer, copied) = recording_writer();
        let original = add(&t.pipeline, "same text").await;
        add(&t.pipeline, "newer").await;
        let result = save_edited_clip(&t.pipeline, &writer, original, "same text".into(), true)
            .await
            .expect("save");
        assert!(!result.created);
        assert!(result.clip.is_none());
        assert!(result.copied, "copy still honoured");
        assert_eq!(*copied.lock().expect("lock"), ["same text"]);
        assert_eq!(t.tmp.db.get_recent_clips(10).await.expect("recent").len(), 2);
    }

    #[tokio::test]
    async fn empty_oversized_and_missing_are_rejected() {
        let t = test_pipeline(500).await;
        let (writer, _) = recording_writer();
        let original = add(&t.pipeline, "text").await;
        for bad in ["", "   \n\t "] {
            let err = save_edited_clip(&t.pipeline, &writer, original, bad.into(), false)
                .await
                .expect_err("empty");
            assert_eq!(err.kind, ClipEditErrorKind::EmptyContent);
        }
        let huge = "x".repeat(MAX_EDIT_BYTES + 1);
        let err = save_edited_clip(&t.pipeline, &writer, original, huge, false)
            .await
            .expect_err("too large");
        assert_eq!(err.kind, ClipEditErrorKind::TooLarge);
        let err = save_edited_clip(&t.pipeline, &writer, 999_999, "new".into(), false)
            .await
            .expect_err("missing");
        assert_eq!(err.kind, ClipEditErrorKind::OriginalNotFound);
        t.tmp.db.soft_delete_clip(original).await.expect("delete");
        let err = save_edited_clip(&t.pipeline, &writer, original, "new".into(), false)
            .await
            .expect_err("deleted");
        assert_eq!(err.kind, ClipEditErrorKind::OriginalNotFound);
        assert_eq!(t.tmp.db.get_recent_clips(10).await.expect("recent").len(), 0);
    }

    #[tokio::test]
    async fn copy_flag_does_not_create_a_second_entry() {
        let t = test_pipeline(500).await;
        let (writer, copied) = recording_writer();
        let original = add(&t.pipeline, "draft").await;
        let result = save_edited_clip(&t.pipeline, &writer, original, "final".into(), true)
            .await
            .expect("save");
        assert!(result.created && result.copied);
        assert_eq!(*copied.lock().expect("lock"), ["final"]);
        // The watcher then reports the clipboard change; it must be skipped.
        assert!(t.pipeline.capture(text("final")).await.expect("capture").is_none());
        assert_eq!(t.tmp.db.get_recent_clips(10).await.expect("recent").len(), 2);
    }

    #[tokio::test]
    async fn failed_copy_still_saves() {
        let t = test_pipeline(500).await;
        let writer: ClipboardWriter = Arc::new(|_| Err("no clipboard".to_string()));
        let original = add(&t.pipeline, "a").await;
        let result = save_edited_clip(&t.pipeline, &writer, original, "b".into(), true)
            .await
            .expect("save");
        assert!(result.created);
        assert!(!result.copied);
        assert!(!t.pipeline.self_copy.take_if_self_copy("b"));
    }

    #[tokio::test]
    async fn clip_content_returns_full_text() {
        let t = test_pipeline(500).await;
        let long = "z".repeat(20_000);
        let id = add(&t.pipeline, &long).await;
        assert_eq!(clip_content(&t.pipeline, id).await.expect("content"), long);
        let err = clip_content(&t.pipeline, 424_242).await.expect_err("missing");
        assert_eq!(err.kind, ClipEditErrorKind::ClipNotFound);
    }
}
