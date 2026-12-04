//! The list of clips the picker offers, taken once when it opens.
//!
//! The full text and ids stay in Rust. The window receives only a short
//! preview of each clip, its age and its flags, and answers with an index.

use chrono::{DateTime, Utc};
use serde::Serialize;

use crate::storage::Clip;

/// Longest preview sent to the window, in characters.
pub const PREVIEW_MAX_CHARS: usize = 300;

/// The stored category of clips detected as code.
const CODE_CATEGORY: &str = "Code";

/// Marker appended to a preview that was cut short.
const PREVIEW_CUT: &str = "...";

/// Which clips the picker may show.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ItemRules {
    /// Most clips shown.
    pub count: usize,
    /// Whether pinned clips may appear.
    pub include_pinned: bool,
    /// Whether clips received from other devices may appear.
    pub include_received: bool,
}

/// One clip as the window sees it: no id and no full text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PickerItem {
    /// Up to [`PREVIEW_MAX_CHARS`] characters with whitespace runs collapsed.
    pub preview: String,
    /// Seconds since the clip was captured.
    pub age_seconds: i64,
    /// Whether the clip is pinned.
    pub pinned: bool,
    /// Whether the clip came from another device.
    pub received: bool,
    /// Whether the clip is in the "Code" category, shown in monospace.
    pub code: bool,
}

/// One clip as Rust keeps it for the open picker. Memory only.
#[derive(Clone, PartialEq, Eq)]
pub struct SnapshotEntry {
    /// The clip's id.
    pub id: i64,
    /// The full text that is copied when this entry is chosen.
    pub content: String,
}

impl std::fmt::Debug for SnapshotEntry {
    // Clip text must never reach a log, so Debug shows only the id and length.
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SnapshotEntry")
            .field("id", &self.id)
            .field("chars", &self.content.chars().count())
            .finish()
    }
}

/// Whether a clip was received from another device.
pub fn is_received(clip: &Clip) -> bool {
    clip.source_app.as_deref() == Some("synapt")
}

/// Whether the rules allow `clip` at all.
fn allowed(clip: &Clip, rules: &ItemRules) -> bool {
    clip.deleted_at.is_none()
        && clip.content_type == "text"
        && (rules.include_pinned || !clip.pinned)
        && (rules.include_received || !is_received(clip))
}

/// Collapse whitespace runs (newlines included) to one space, trim, and cut to
/// [`PREVIEW_MAX_CHARS`]. Stops reading once the preview is full, so a huge
/// clip costs no more than a short one.
pub fn preview_text(content: &str) -> String {
    let mut out = String::new();
    let mut chars = 0usize;
    let mut pending_space = false;
    let mut cut = false;
    for ch in content.chars() {
        if ch.is_whitespace() {
            pending_space = chars > 0;
            continue;
        }
        let needed = if pending_space { 2 } else { 1 };
        if chars + needed > PREVIEW_MAX_CHARS {
            cut = true;
            break;
        }
        if pending_space {
            out.push(' ');
            chars += 1;
            pending_space = false;
        }
        out.push(ch);
        chars += 1;
    }
    if cut {
        out.push_str(PREVIEW_CUT);
    }
    out
}

/// Seconds between a stored `created_at` and `now`, never negative.
pub fn age_seconds(created_at: &str, now: DateTime<Utc>) -> i64 {
    let created = crate::synapt::listener::parse_created_at(created_at);
    (now - created).num_seconds().max(0)
}

/// Build the picker list from clips already ordered newest first. Clips the
/// rules forbid are skipped even if the query returned them.
pub fn build_items(
    clips: Vec<Clip>,
    rules: &ItemRules,
    now: DateTime<Utc>,
) -> (Vec<SnapshotEntry>, Vec<PickerItem>) {
    let mut entries = Vec::new();
    let mut items = Vec::new();
    for clip in clips.into_iter().filter(|c| allowed(c, rules)).take(rules.count) {
        items.push(PickerItem {
            preview: preview_text(&clip.content),
            age_seconds: age_seconds(&clip.created_at, now),
            pinned: clip.pinned,
            received: is_received(&clip),
            code: clip.category.as_deref() == Some(CODE_CATEGORY),
        });
        entries.push(SnapshotEntry { id: clip.id, content: clip.content });
    }
    (entries, items)
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    fn clip(id: i64, content: &str) -> Clip {
        Clip {
            id,
            content: content.to_string(),
            content_type: "text".into(),
            created_at: "2026-12-03 10:00:00".into(),
            source_app: None,
            pinned: false,
            deleted_at: None,
            was_compressed: false,
            original_size: content.len() as i64,
            compressed_size: content.len() as i64,
            category: None,
            sender_name: None,
            sender_peer_id: None,
        }
    }

    fn rules(count: usize, pinned: bool, received: bool) -> ItemRules {
        ItemRules { count, include_pinned: pinned, include_received: received }
    }

    fn now() -> DateTime<Utc> {
        Utc.with_ymd_and_hms(2026, 12, 3, 10, 1, 30).single().unwrap_or_default()
    }

    #[test]
    fn keeps_order_and_count() {
        let clips = (1..=8).rev().map(|i| clip(i, &format!("clip {i}"))).collect();
        let (entries, items) = build_items(clips, &rules(5, false, false), now());
        assert_eq!(entries.iter().map(|e| e.id).collect::<Vec<_>>(), vec![8, 7, 6, 5, 4]);
        assert_eq!(items[0].preview, "clip 8");
        assert_eq!(items.len(), 5);
        let (three, _) = build_items(
            (1..=8).rev().map(|i| clip(i, "x")).collect(),
            &rules(3, false, false),
            now(),
        );
        assert_eq!(three.len(), 3);
    }

    #[test]
    fn every_allowed_count_sizes_the_snapshot() {
        for count in crate::picker::settings::ALLOWED_COUNTS {
            let clips = (1..=12).rev().map(|i| clip(i, "x")).collect();
            let (entries, items) = build_items(clips, &rules(count, false, false), now());
            assert_eq!((entries.len(), items.len()), (count, count));
            let few = (1..=2).rev().map(|i| clip(i, "x")).collect();
            assert_eq!(build_items(few, &rules(count, false, false), now()).1.len(), 2);
        }
    }

    #[test]
    fn pinned_and_received_switches() {
        let mut pinned = clip(3, "pinned");
        pinned.pinned = true;
        let mut received = clip(2, "from phone");
        received.source_app = Some("synapt".into());
        received.sender_name = Some("Phone".into());
        let plain = clip(1, "plain");
        let all = vec![pinned, received, plain];

        let ids = |r: ItemRules| {
            build_items(all.clone(), &r, now()).0.iter().map(|e| e.id).collect::<Vec<_>>()
        };
        assert_eq!(ids(rules(5, false, false)), vec![1]);
        assert_eq!(ids(rules(5, true, false)), vec![3, 1]);
        assert_eq!(ids(rules(5, false, true)), vec![2, 1]);
        assert_eq!(ids(rules(5, true, true)), vec![3, 2, 1]);

        let (_, items) = build_items(all, &rules(5, true, true), now());
        assert!(items.iter().all(|i| !i.code));
        assert!(items[0].pinned && !items[0].received);
        assert!(items[1].received && !items[1].pinned);
    }

    #[test]
    fn code_category_is_flagged() {
        let mut code = clip(2, "fn main() {}");
        code.category = Some("Code".into());
        let mut link = clip(1, "https://x.y");
        link.category = Some("Links".into());
        let (_, items) = build_items(vec![code, link], &rules(5, false, false), now());
        assert_eq!(items.iter().map(|i| i.code).collect::<Vec<_>>(), vec![true, false]);
    }

    #[test]
    fn deleted_and_non_text_clips_are_excluded() {
        let mut deleted = clip(3, "gone");
        deleted.deleted_at = Some("2026-12-03 10:00:05".into());
        let mut image = clip(2, "img");
        image.content_type = "image".into();
        let (entries, _) =
            build_items(vec![deleted, image, clip(1, "ok")], &rules(5, true, true), now());
        assert_eq!(entries.iter().map(|e| e.id).collect::<Vec<_>>(), vec![1]);
    }

    #[test]
    fn empty_history_gives_an_empty_list() {
        let (entries, items) = build_items(Vec::new(), &rules(5, true, true), now());
        assert!(entries.is_empty() && items.is_empty());
    }

    #[test]
    fn previews_collapse_whitespace_and_are_cut() {
        assert_eq!(preview_text("  line one\n\n\tline   two \r\n"), "line one line two");
        assert_eq!(preview_text("\n \t"), "");
        let long = "a".repeat(1000);
        let p = preview_text(&long);
        assert_eq!(p.chars().count(), PREVIEW_MAX_CHARS + PREVIEW_CUT.len());
        assert!(p.ends_with(PREVIEW_CUT));
        let exact = "b".repeat(PREVIEW_MAX_CHARS);
        assert_eq!(preview_text(&exact), exact);
        // Multi-byte characters are counted as characters, never split.
        let wide = "\u{00e9}".repeat(400);
        assert_eq!(preview_text(&wide).chars().count(), PREVIEW_MAX_CHARS + 3);
    }

    #[test]
    fn the_full_text_stays_in_the_snapshot() {
        let long = format!("{}\nsecond line", "z".repeat(500));
        let (entries, items) = build_items(vec![clip(1, &long)], &rules(5, false, false), now());
        assert_eq!(entries[0].content, long);
        assert!(items[0].preview.len() < long.len());
        assert!(!format!("{:?}", entries[0]).contains("zzz"), "Debug must not show clip text");
    }

    #[test]
    fn ages_are_seconds_and_never_negative() {
        assert_eq!(age_seconds("2026-12-03 10:00:00", now()), 90);
        assert_eq!(age_seconds("2026-12-03 11:00:00", now()), 0);
        assert_eq!(age_seconds("2026-12-03T10:01:00Z", now()), 30);
    }

    #[tokio::test]
    async fn database_query_applies_the_same_rules() {
        let tmp = crate::synapt::listener::tests::temp_db().await;
        let db = &tmp.db;
        let old = db.insert_clip("oldest", "text", None).await.expect("insert").id;
        let pinned = db.insert_clip("pinned", "text", None).await.expect("insert").id;
        db.toggle_pin(pinned).await.expect("pin");
        let received = db.insert_received_clip("from phone", "peer-1", "Phone").await.expect("recv");
        let deleted = db.insert_clip("deleted", "text", None).await.expect("insert").id;
        db.soft_delete_clip(deleted).await.expect("delete");
        let newest = db.insert_clip("newest", "text", None).await.expect("insert").id;

        let ids = |clips: Vec<Clip>| clips.iter().map(|c| c.id).collect::<Vec<_>>();
        let plain = db.get_picker_clips(5, false, false).await.expect("query");
        assert_eq!(ids(plain), vec![newest, old]);
        let everything = db.get_picker_clips(5, true, true).await.expect("query");
        assert_eq!(ids(everything), vec![newest, received, pinned, old]);
        let limited = db.get_picker_clips(1, true, true).await.expect("query");
        assert_eq!(ids(limited), vec![newest]);
    }
}
