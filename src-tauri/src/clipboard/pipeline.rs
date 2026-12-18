//! The single path a new clip takes into history.
//!
//! Clipboard captures and saved edits both go through [`Pipeline::ingest`], so
//! every new clip gets the same duplicate check, compression, search indexing,
//! ranking, system category, undo history, grouping, `clip:new` event, tray
//! count and history limit.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use tokio::sync::Mutex;

use super::self_copy::SelfCopyGuard;
use super::watcher::NewClip;
use crate::dsa::{should_group, ClipGroupManager, SkipList, VersionHistory};
use crate::search::depq::Depq;
use crate::search::engine::SearchEngine;
use crate::storage::{Clip, Db, DbError};
use crate::synapt::listener::EventSink;

/// Called with the new clip count so the tray tooltip can follow it.
pub type CountSink = Arc<dyn Fn(usize) + Send + Sync + 'static>;

/// What happened to a clip offered to the pipeline.
#[derive(Debug)]
pub enum IngestOutcome {
    /// Stored as a new entry.
    Inserted(Box<Clip>),
    /// Identical to the newest clip, so nothing was stored.
    Duplicate,
}

/// Everything a new clip updates, shared by capture and editing.
#[derive(Clone)]
pub struct Pipeline {
    /// Clip storage.
    pub db: Arc<Db>,
    /// Search indexes and the duplicate bloom filter.
    pub search_engine: Arc<Mutex<SearchEngine>>,
    /// Eviction order for the history limit.
    pub expiry_depq: Arc<Mutex<Depq<(String, i64)>>>,
    /// Undo history.
    pub clip_history: Arc<Mutex<VersionHistory<Clip>>>,
    /// Related-clip groups.
    pub group_manager: Arc<Mutex<ClipGroupManager>>,
    /// Ranking skip list.
    pub clip_index: Arc<Mutex<SkipList>>,
    /// Number of clips captured, for the tray tooltip.
    pub clip_count: Arc<AtomicUsize>,
    /// Copies the app made itself, skipped by [`Pipeline::capture`].
    pub self_copy: Arc<SelfCopyGuard>,
    /// Emits `clip:new`.
    pub events: EventSink,
    /// Refreshes the tray tooltip.
    pub on_count: CountSink,
    /// Most unpinned clips kept before the oldest is evicted.
    pub history_limit: usize,
}

impl Pipeline {
    /// Handle a clipboard change from a watcher: skip copies the app made
    /// itself, then ingest.
    pub async fn capture(&self, new_clip: NewClip) -> Result<Option<IngestOutcome>, DbError> {
        // A copy SynaptClip made itself (panel, Synapt, edit) is already in
        // history; recording it again would duplicate it.
        if self.self_copy.take_if_self_copy(&new_clip.content) {
            tracing::debug!("skipped a clipboard change made by SynaptClip");
            return Ok(None);
        }
        self.ingest(new_clip).await.map(Some)
    }

    /// Store a new clip and update every index, unless it repeats the newest clip.
    pub async fn ingest(&self, new_clip: NewClip) -> Result<IngestOutcome, DbError> {
        let is_probable_dup = self.search_engine.lock().await.is_probable_duplicate(&new_clip.content);
        if is_probable_dup {
            match self.db.get_last_clip_content().await {
                Ok(Some(ref last)) if last == &new_clip.content => {
                    return Ok(IngestOutcome::Duplicate)
                }
                Err(e) => tracing::warn!("Failed to check last clip: {e}"),
                _ => {}
            }
        }

        let mut clip = self
            .db
            .insert_clip(&new_clip.content, &new_clip.content_type, new_clip.source_app.as_deref())
            .await?;

        self.search_engine.lock().await.index_clip(clip.id, &clip.content);
        self.expiry_depq.lock().await.push((clip.created_at.clone(), clip.id));
        {
            let score = crate::clip_score(&clip.created_at, clip.pinned);
            self.clip_index.lock().await.insert(score, clip.id);
        }

        // Auto-tag with a system category, unless the user has switched that
        // category's detection off.
        if let Some(category) = crate::category_detect::detect_system_category(&clip.content) {
            let key = crate::category_detect::enabled_setting_key(category);
            let enabled =
                self.db.get_setting(&key).await.ok().flatten().as_deref() != Some("false");
            if enabled {
                match self.db.assign_category(clip.id, Some(category)).await {
                    Ok(()) => clip.category = Some(category.to_string()),
                    Err(e) => tracing::warn!("Failed to auto-assign category: {e}"),
                }
            }
        }

        {
            let mut history = self.clip_history.lock().await;
            let new_version = history.current().prepend(clip.clone());
            history.push(new_version);
        }

        let recent = match self.db.get_recent_clips(21).await {
            Ok(r) => r,
            Err(e) => {
                tracing::warn!("Failed to fetch recent for grouping: {e}");
                Vec::new()
            }
        };
        {
            let mut mgr = self.group_manager.lock().await;
            mgr.add_clip(clip.id);
            for other in recent.iter() {
                if other.id == clip.id {
                    continue;
                }
                if should_group(&clip, other) {
                    mgr.add_clip(other.id);
                    mgr.group_clips(clip.id, other.id);
                }
            }
        }

        match serde_json::to_value(&clip) {
            Ok(payload) => (self.events)("clip:new", payload),
            Err(e) => tracing::warn!("Failed to serialize clip:new event: {e}"),
        }

        let new_count = self.clip_count.fetch_add(1, Ordering::Relaxed) + 1;
        (self.on_count)(new_count);

        self.enforce_limit().await;
        Ok(IngestOutcome::Inserted(Box::new(clip)))
    }

    /// Evict the oldest clips beyond the history limit.
    async fn enforce_limit(&self) {
        let mut depq_guard = self.expiry_depq.lock().await;
        while depq_guard.len() > self.history_limit {
            let Some((_, evict_id)) = depq_guard.pop_min() else {
                break;
            };
            drop(depq_guard);
            if let Err(e) = self.db.hard_delete_clip(evict_id).await {
                tracing::warn!("Failed to evict clip {evict_id}: {e}");
            } else {
                self.search_engine.lock().await.remove_clip(evict_id, "");
                self.group_manager.lock().await.remove_clip(evict_id);
                self.clip_index.lock().await.remove(evict_id);
            }
            depq_guard = self.expiry_depq.lock().await;
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::dsa::PersistentList;

    /// A pipeline over a temp database that records emitted events.
    pub(crate) struct TestPipeline {
        pub tmp: crate::synapt::listener::tests::TempDb,
        pub pipeline: Pipeline,
        pub events: Arc<std::sync::Mutex<Vec<String>>>,
    }

    pub(crate) async fn test_pipeline(history_limit: usize) -> TestPipeline {
        let tmp = crate::synapt::listener::tests::temp_db().await;
        let events = Arc::new(std::sync::Mutex::new(Vec::new()));
        let sink = Arc::clone(&events);
        let pipeline = Pipeline {
            db: Arc::clone(&tmp.db),
            search_engine: Arc::new(Mutex::new(SearchEngine::new())),
            expiry_depq: Arc::new(Mutex::new(Depq::new())),
            clip_history: Arc::new(Mutex::new(VersionHistory::new(PersistentList::new()))),
            group_manager: Arc::new(Mutex::new(ClipGroupManager::new())),
            clip_index: Arc::new(Mutex::new(SkipList::new())),
            clip_count: Arc::new(AtomicUsize::new(0)),
            self_copy: Arc::new(SelfCopyGuard::new()),
            events: Arc::new(move |name: &str, _| sink.lock().expect("lock").push(name.to_string())),
            on_count: Arc::new(|_| {}),
            history_limit,
        };
        TestPipeline { tmp, pipeline, events }
    }

    pub(crate) fn text(content: &str) -> NewClip {
        NewClip { content: content.to_string(), content_type: "text".to_string(), source_app: None }
    }

    #[tokio::test]
    async fn ingest_stores_indexes_and_emits() {
        let t = test_pipeline(500).await;
        let outcome = t.pipeline.ingest(text("https://example.com")).await.expect("ingest");
        let IngestOutcome::Inserted(clip) = outcome else {
            panic!("expected an insert");
        };
        assert_eq!(clip.category.as_deref(), Some("Links"));
        let stored = t.tmp.db.get_clip_by_id(clip.id).await.expect("q").expect("row");
        assert_eq!(stored.category.as_deref(), Some("Links"));
        assert!(t.pipeline.search_engine.lock().await.is_probable_duplicate("https://example.com"));
        assert_eq!(t.pipeline.clip_index.lock().await.top_n(1), [clip.id]);
        assert_eq!(t.pipeline.clip_history.lock().await.current().len(), 1);
        assert_eq!(*t.events.lock().expect("lock"), ["clip:new"]);
        assert_eq!(t.pipeline.clip_count.load(Ordering::Relaxed), 1);
    }

    #[tokio::test]
    async fn repeat_of_the_newest_clip_is_a_duplicate() {
        let t = test_pipeline(500).await;
        t.pipeline.ingest(text("same")).await.expect("first");
        let again = t.pipeline.ingest(text("same")).await.expect("second");
        assert!(matches!(again, IngestOutcome::Duplicate));
        assert_eq!(t.tmp.db.get_recent_clips(10).await.expect("recent").len(), 1);
    }

    #[tokio::test]
    async fn history_limit_evicts_the_oldest() {
        let t = test_pipeline(3).await;
        let mut ids = Vec::new();
        for i in 0..5 {
            if let IngestOutcome::Inserted(c) =
                t.pipeline.ingest(text(&format!("clip {i}"))).await.expect("ingest")
            {
                ids.push(c.id);
            }
        }
        let remaining = t.tmp.db.get_recent_clips(10).await.expect("recent");
        assert_eq!(remaining.len(), 3);
        assert!(remaining.iter().all(|c| c.id != ids[0] && c.id != ids[1]));
    }

    #[tokio::test]
    async fn capture_skips_a_noted_self_copy_once() {
        let t = test_pipeline(500).await;
        t.pipeline.ingest(text("older")).await.expect("older");
        t.pipeline.ingest(text("newest")).await.expect("newest");
        t.pipeline.self_copy.note("older");
        assert!(t.pipeline.capture(text("older")).await.expect("capture").is_none());
        assert_eq!(t.tmp.db.get_recent_clips(10).await.expect("recent").len(), 2);
        // The user copying it again later is recorded as usual.
        assert!(t.pipeline.capture(text("older")).await.expect("capture").is_some());
        assert_eq!(t.tmp.db.get_recent_clips(10).await.expect("recent").len(), 3);
    }
}
