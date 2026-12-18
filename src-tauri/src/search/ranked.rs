//! The clip search used by the panel's search box and by Synapt's `clip:`
//! prefix, so both rank results the same way. Read only: it never writes.

use std::collections::HashMap;

use tokio::sync::Mutex;

use crate::dsa::SkipList;
use crate::search::engine::{SearchEngine, SearchResult};
use crate::storage::{decode_on_worker, Clip, Db, DbError};

/// How many of the newest clips a search looks through.
pub const SEARCH_WINDOW: i64 = 500;

/// Ranked search results and the clips they refer to.
#[derive(Default)]
pub struct RankedSearch {
    /// Results, best first.
    pub results: Vec<SearchResult>,
    /// The searched clips by id, so callers can read content without a query.
    pub clips: HashMap<i64, Clip>,
}

/// Search the newest [`SEARCH_WINDOW`] clips for `query`. Results are ordered
/// by score, with ties broken by the ranking skip list (recency, then pinned).
pub async fn ranked_search(
    db: &Db,
    engine: &Mutex<SearchEngine>,
    index: &Mutex<SkipList>,
    query: &str,
) -> Result<RankedSearch, DbError> {
    if query.trim().is_empty() {
        return Ok(RankedSearch::default());
    }

    let mut recent = decode_on_worker(db.get_recent_encoded(SEARCH_WINDOW).await?).await?;

    let recent_ids: Vec<i64> = recent.iter().take(20).map(|c| c.id).collect();
    let all_clips: Vec<(i64, String, bool)> = recent
        .iter_mut()
        .map(|c| (c.id, std::mem::take(&mut c.content), c.pinned))
        .collect();

    let mut results = engine.lock().await.search(query, &all_clips, &recent_ids);

    let ranked_ids = index.lock().await.iter_ranked();
    let rank_map: HashMap<i64, usize> =
        ranked_ids.iter().enumerate().map(|(i, &id)| (id, i)).collect();

    results.sort_by(|a, b| {
        let ra = rank_map.get(&a.clip_id).copied().unwrap_or(usize::MAX);
        let rb = rank_map.get(&b.clip_id).copied().unwrap_or(usize::MAX);
        let score_ord = b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal);
        if a.score == b.score {
            ra.cmp(&rb)
        } else {
            score_ord
        }
    });

    let clips = recent
        .into_iter()
        .zip(all_clips)
        .map(|(mut clip, (_, content, _))| {
            clip.content = content;
            (clip.id, clip)
        })
        .collect();

    Ok(RankedSearch { results, clips })
}
