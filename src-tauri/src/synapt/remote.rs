//! Browsing another device's clipboard through Synapt.
//!
//! SynaptClip asks the local Synapt for `GET /v1/peers/{peer_id}/clips`, and
//! Synapt fetches the trusted peer's clips over its encrypted peer session.
//! The last successful snapshot per peer is kept in memory so the panel can
//! still show it, with its `fetched_at`, while the device is offline.
//!
//! Nothing from another device is written to the database, to files or to the
//! logs: logs carry only the device name and the outcome. The cache lives only
//! as long as the process and is cleared on quit.

use std::sync::Mutex;
use std::time::Duration;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use synapt_core::{
    clamp_clip_limit, truncate_chars, ClipSnapshot, ClipSummary, CLIP_QUERY_MAX_CHARS,
    CLIP_SNAPSHOT_MAX_BYTES,
};

/// Synapt's local API base URL.
pub const SYNAPT_API: &str = "http://127.0.0.1:57321";

/// Time allowed for a browse request. Synapt gives the peer 5 seconds, so this
/// leaves room for Synapt to answer with its own `peer_timeout`.
pub const BROWSE_TIMEOUT: Duration = Duration::from_secs(6);

/// Most peers whose last snapshot is kept.
pub const MAX_CACHED_PEERS: usize = 8;

/// Largest raw response accepted before parsing. Synapt trims to the snapshot
/// cap; anything far larger is refused rather than buffered.
const MAX_RESPONSE_BYTES: usize = 4 * CLIP_SNAPSHOT_MAX_BYTES;

/// Longest peer id accepted. Synapt's ids are UUIDs.
const MAX_PEER_ID_CHARS: usize = 128;

/// Why browsing or copying a remote clip failed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RemoteClipErrorKind {
    /// Synapt is not running.
    BridgeInactive,
    /// The local Synapt is too old to browse other devices.
    SynaptUnsupported,
    /// The device is not trusted, or not online.
    PeerNotFound,
    /// The device has not shared its clipboard with this one.
    NotShared,
    /// SynaptClip is not running on the device, or is too old.
    PeerClipboardUnavailable,
    /// The device runs a Synapt older than 0.7.0.
    PeerUnsupported,
    /// The device did not answer in time.
    PeerTimeout,
    /// No snapshot of this device is cached.
    NoSnapshot,
    /// The clip is not in the cached snapshot.
    ClipNotFound,
    /// The clip was cut by the sharing caps, so copying it would paste partial text.
    ContentTruncated,
    /// The clipboard could not be written.
    ClipboardFailed,
    /// Anything else.
    Other,
}

impl RemoteClipErrorKind {
    /// The fixed user-facing message for this kind. Never carries internal text.
    pub fn message(self) -> &'static str {
        match self {
            Self::BridgeInactive => "Synapt is not running.",
            Self::SynaptUnsupported => "Update Synapt to browse other devices' clipboards.",
            Self::PeerNotFound => "That device is offline or no longer trusted.",
            Self::NotShared => "That device has not shared its clipboard with this one.",
            Self::PeerClipboardUnavailable => "SynaptClip is not running on that device.",
            Self::PeerUnsupported => "That device needs a newer Synapt.",
            Self::PeerTimeout => "That device did not answer in time.",
            Self::NoSnapshot => "Nothing has been fetched from that device yet.",
            Self::ClipNotFound => "That clip is no longer in the list.",
            Self::ContentTruncated => {
                "That clip is too long to share in full, so it cannot be copied."
            }
            Self::ClipboardFailed => "Could not put the clip on the clipboard.",
            Self::Other => "Could not get that device's clipboard.",
        }
    }
}

/// A typed error the UI can explain.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, thiserror::Error)]
#[error("{message}")]
pub struct RemoteClipError {
    /// Machine-readable kind.
    pub kind: RemoteClipErrorKind,
    /// User-facing description.
    pub message: String,
}

impl From<RemoteClipErrorKind> for RemoteClipError {
    fn from(kind: RemoteClipErrorKind) -> Self {
        Self { kind, message: kind.message().to_string() }
    }
}

/// Another device's recent clips.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct PeerSnapshot {
    /// The device's id, as Synapt's peer list gives it.
    pub peer_id: String,
    /// The device's display name.
    pub device_name: String,
    /// When the device produced the list.
    pub fetched_at: DateTime<Utc>,
    /// The search the list answers, if any.
    pub query: Option<String>,
    /// Clips, in the device's order, capped by the core limits.
    pub clips: Vec<ClipSummary>,
    /// Whether clips were left out.
    pub truncated: bool,
    /// True when this came from the cache rather than a fresh fetch.
    pub from_cache: bool,
}

/// The last successful snapshot per peer, in memory only.
#[derive(Default)]
pub struct RemoteClipCache {
    /// Oldest stored first.
    entries: Mutex<Vec<PeerSnapshot>>,
}

impl RemoteClipCache {
    /// Create an empty cache.
    pub fn new() -> Self {
        Self::default()
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Vec<PeerSnapshot>> {
        self.entries.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Replace the peer's snapshot, dropping the least recently stored peer
    /// when more than [`MAX_CACHED_PEERS`] are held.
    pub fn store(&self, snapshot: PeerSnapshot) {
        let mut entries = self.lock();
        entries.retain(|s| s.peer_id != snapshot.peer_id);
        entries.push(PeerSnapshot { from_cache: true, ..snapshot });
        while entries.len() > MAX_CACHED_PEERS {
            entries.remove(0);
        }
    }

    /// The peer's cached snapshot, marked as from the cache.
    pub fn get(&self, peer_id: &str) -> Option<PeerSnapshot> {
        self.lock().iter().find(|s| s.peer_id == peer_id).cloned()
    }

    /// Forget one peer.
    pub fn remove(&self, peer_id: &str) {
        self.lock().retain(|s| s.peer_id != peer_id);
    }

    /// Forget every peer.
    pub fn clear(&self) {
        self.lock().clear();
    }

    /// Number of peers held.
    pub fn len(&self) -> usize {
        self.lock().len()
    }

    /// Full content of a cached clip, refusing clips cut by the sharing caps.
    pub fn clip_content(&self, peer_id: &str, clip_id: i64) -> Result<String, RemoteClipError> {
        let entries = self.lock();
        let snapshot = entries
            .iter()
            .find(|s| s.peer_id == peer_id)
            .ok_or(RemoteClipErrorKind::NoSnapshot)?;
        let clip = snapshot
            .clips
            .iter()
            .find(|c| c.id == clip_id)
            .ok_or(RemoteClipErrorKind::ClipNotFound)?;
        if clip.content_truncated {
            return Err(RemoteClipErrorKind::ContentTruncated.into());
        }
        Ok(clip.content.clone())
    }

    /// The device name the cache knows for a peer, for logging.
    fn device_name(&self, peer_id: &str) -> Option<String> {
        self.lock().iter().find(|s| s.peer_id == peer_id).map(|s| s.device_name.clone())
    }
}

/// Whether a peer id is safe to put in a URL path. Synapt's ids are UUIDs.
fn valid_peer_id(peer_id: &str) -> bool {
    !peer_id.is_empty()
        && peer_id.len() <= MAX_PEER_ID_CHARS
        && peer_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// Map a transport failure to a kind.
fn map_send_error(e: &reqwest::Error) -> RemoteClipErrorKind {
    if e.is_timeout() {
        RemoteClipErrorKind::PeerTimeout
    } else if e.is_connect() {
        RemoteClipErrorKind::BridgeInactive
    } else {
        RemoteClipErrorKind::Other
    }
}

/// Map a non-success answer from Synapt, by its error code first, then status.
fn map_error_response(status: u16, error_code: Option<&str>) -> RemoteClipErrorKind {
    match error_code {
        Some("peer_not_found") => RemoteClipErrorKind::PeerNotFound,
        Some("not_shared") => RemoteClipErrorKind::NotShared,
        Some("peer_clipboard_unavailable") => RemoteClipErrorKind::PeerClipboardUnavailable,
        Some("peer_unsupported") => RemoteClipErrorKind::PeerUnsupported,
        Some("peer_timeout") => RemoteClipErrorKind::PeerTimeout,
        Some(_) => RemoteClipErrorKind::Other,
        // No contract error body: an older Synapt without the route answers a
        // bare 404 or 405.
        None => match status {
            404 | 405 => RemoteClipErrorKind::SynaptUnsupported,
            403 => RemoteClipErrorKind::NotShared,
            504 => RemoteClipErrorKind::PeerTimeout,
            _ => RemoteClipErrorKind::Other,
        },
    }
}

#[derive(Deserialize)]
struct ErrorBody {
    #[serde(default)]
    error: Option<String>,
}

#[derive(Deserialize)]
struct DeviceBody {
    #[serde(default)]
    name: String,
}

#[derive(Deserialize)]
struct PeerClipsBody {
    device: DeviceBody,
    #[serde(default)]
    fetched_at: Option<String>,
    #[serde(default)]
    clips: Vec<ClipSummary>,
    #[serde(default)]
    truncated: bool,
}

/// Read a body, refusing anything over `max` bytes.
async fn read_capped(mut response: reqwest::Response, max: usize) -> Result<Vec<u8>, RemoteClipErrorKind> {
    let mut body = Vec::new();
    loop {
        match response.chunk().await {
            Ok(Some(chunk)) => {
                if body.len() + chunk.len() > max {
                    return Err(RemoteClipErrorKind::Other);
                }
                body.extend_from_slice(&chunk);
            }
            Ok(None) => return Ok(body),
            Err(e) => return Err(map_send_error(&e)),
        }
    }
}

/// Ask Synapt at `base` for a peer's clips, applying every core cap.
pub async fn fetch_peer_clips(
    base: &str,
    peer_id: &str,
    limit: Option<usize>,
    query: Option<&str>,
    timeout: Duration,
) -> Result<PeerSnapshot, RemoteClipErrorKind> {
    if !valid_peer_id(peer_id) {
        return Err(RemoteClipErrorKind::PeerNotFound);
    }
    let limit = clamp_clip_limit(limit);
    let query = query
        .map(str::trim)
        .filter(|q| !q.is_empty())
        .map(|q| truncate_chars(q, CLIP_QUERY_MAX_CHARS).0);
    let mut url = format!("{base}/v1/peers/{peer_id}/clips?limit={limit}");
    if let Some(q) = &query {
        url.push_str("&query=");
        url.push_str(&urlencoding::encode(q));
    }

    let client = reqwest::Client::builder()
        .timeout(timeout)
        .build()
        .map_err(|_| RemoteClipErrorKind::Other)?;
    let response = client
        .get(url)
        .send()
        .await
        .map_err(|e| map_send_error(&e))?;

    let status = response.status().as_u16();
    let body = read_capped(response, MAX_RESPONSE_BYTES).await?;
    if status != 200 {
        let code = serde_json::from_slice::<ErrorBody>(&body).ok().and_then(|b| b.error);
        return Err(map_error_response(status, code.as_deref()));
    }

    let parsed: PeerClipsBody =
        serde_json::from_slice(&body).map_err(|_| RemoteClipErrorKind::Other)?;
    let fetched_at = parsed
        .fetched_at
        .as_deref()
        .and_then(|t| DateTime::parse_from_rfc3339(t).ok())
        .map(|t| t.with_timezone(&Utc))
        .unwrap_or_else(Utc::now);
    let mut capped = ClipSnapshot { clips: parsed.clips, truncated: parsed.truncated, fetched_at };
    capped.enforce_caps(limit);

    let device_name = match parsed.device.name.trim() {
        "" => "another device".to_string(),
        name => truncate_chars(name, 100).0,
    };
    Ok(PeerSnapshot {
        peer_id: peer_id.to_string(),
        device_name,
        fetched_at: capped.fetched_at,
        query,
        clips: capped.clips,
        truncated: capped.truncated,
        from_cache: false,
    })
}

/// Fetch a peer's clips and update the cache: replaced on success, kept on
/// failure so the last data stays visible, and dropped on `not_shared` so
/// revoked access stops showing old clips. `fallback_name` names the peer in
/// logs when the cache does not know it.
pub async fn browse(
    cache: &RemoteClipCache,
    base: &str,
    peer_id: &str,
    limit: Option<usize>,
    query: Option<&str>,
    timeout: Duration,
    fallback_name: Option<&str>,
) -> Result<PeerSnapshot, RemoteClipError> {
    match fetch_peer_clips(base, peer_id, limit, query, timeout).await {
        Ok(snapshot) => {
            tracing::info!(
                "remote: fetched {} clips from {}",
                snapshot.clips.len(),
                snapshot.device_name
            );
            cache.store(snapshot.clone());
            Ok(snapshot)
        }
        Err(kind) => {
            let name = cache
                .device_name(peer_id)
                .or_else(|| fallback_name.map(str::to_string))
                .unwrap_or_else(|| "an unknown device".to_string());
            tracing::info!("remote: clipboard request to {name} failed: {kind:?}");
            if kind == RemoteClipErrorKind::NotShared {
                cache.remove(peer_id);
            }
            Err(kind.into())
        }
    }
}

/// Copy a clip from a peer's cached snapshot to the local clipboard. The
/// content comes from the cache, so the UI never sends clip text back. The copy
/// is not guarded, so the watcher records it like any copy the user makes.
pub async fn copy_remote_clip(
    cache: &RemoteClipCache,
    writer: &crate::clipboard::self_copy::ClipboardWriter,
    peer_id: &str,
    clip_id: i64,
) -> Result<(), RemoteClipError> {
    let content = cache.clip_content(peer_id, clip_id)?;
    let name = cache.device_name(peer_id).unwrap_or_else(|| "an unknown device".to_string());
    match crate::clipboard::self_copy::copy_text_unguarded(writer, content).await {
        Ok(()) => {
            tracing::info!("remote: copied a clip from {name}");
            Ok(())
        }
        Err(_) => {
            tracing::warn!("remote: could not copy a clip from {name} to the clipboard");
            Err(RemoteClipErrorKind::ClipboardFailed.into())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{extract::Path, http::StatusCode, routing::get, Json, Router};

    async fn serve(app: Router) -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("addr");
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        format!("http://{addr}")
    }

    fn clip_json(id: i64, content: &str, truncated: bool) -> serde_json::Value {
        serde_json::json!({
            "id": id,
            "content": content,
            "created_at": "2026-12-01T10:00:00Z",
            "source_label": "local",
            "pinned": false,
            "content_truncated": truncated,
        })
    }

    fn error_json(code: &str) -> Json<serde_json::Value> {
        Json(serde_json::json!({ "api_version": "1", "error": code, "message": "internal detail" }))
    }

    /// A stand-in for Synapt whose answer depends on the peer id.
    async fn fake_synapt() -> String {
        let app = Router::new().route(
            "/v1/peers/{peer_id}/clips",
            get(|Path(peer_id): Path<String>| async move {
                let ok = |clips: Vec<serde_json::Value>| {
                    (
                        StatusCode::OK,
                        Json(serde_json::json!({
                            "api_version": "1",
                            "device": { "id": peer_id, "name": "laptop" },
                            "fetched_at": "2026-12-01T10:05:00Z",
                            "clips": clips,
                            "truncated": false,
                        })),
                    )
                };
                match peer_id.as_str() {
                    "unknown" => (StatusCode::NOT_FOUND, error_json("peer_not_found")),
                    "denied" => (StatusCode::FORBIDDEN, error_json("not_shared")),
                    "noclip" => (StatusCode::BAD_GATEWAY, error_json("peer_clipboard_unavailable")),
                    "oldpeer" => (StatusCode::BAD_GATEWAY, error_json("peer_unsupported")),
                    "slowpeer" => (StatusCode::GATEWAY_TIMEOUT, error_json("peer_timeout")),
                    "broken" => (StatusCode::BAD_GATEWAY, error_json("peer_request_failed")),
                    "hang" => {
                        tokio::time::sleep(Duration::from_secs(5)).await;
                        ok(vec![])
                    }
                    "huge" => {
                        let long = "x".repeat(synapt_core::CLIP_MAX_CHARS * 2);
                        ok((0..80).map(|i| clip_json(i, &long, false)).collect())
                    }
                    _ => ok(vec![
                        clip_json(1, "git status", false),
                        clip_json(2, "cut short", true),
                    ]),
                }
            }),
        );
        serve(app).await
    }

    fn snapshot(peer_id: &str) -> PeerSnapshot {
        PeerSnapshot {
            peer_id: peer_id.to_string(),
            device_name: format!("device {peer_id}"),
            fetched_at: Utc::now(),
            query: None,
            clips: vec![],
            truncated: false,
            from_cache: false,
        }
    }

    #[tokio::test]
    async fn success_returns_and_caches_the_snapshot() {
        let base = fake_synapt().await;
        let cache = RemoteClipCache::new();
        let snap = browse(&cache, &base, "peer-1", Some(5), Some(" git "), BROWSE_TIMEOUT, None)
            .await
            .expect("browse");
        assert_eq!(snap.device_name, "laptop");
        assert!(!snap.from_cache);
        assert_eq!(snap.query.as_deref(), Some("git"));
        assert_eq!(snap.clips.len(), 2);
        assert_eq!(snap.fetched_at.to_rfc3339(), "2026-12-01T10:05:00+00:00");
        let cached = cache.get("peer-1").expect("cached");
        assert!(cached.from_cache);
        assert_eq!(cached.clips, snap.clips);
    }

    #[tokio::test]
    async fn every_error_code_maps_to_a_kind() {
        let base = fake_synapt().await;
        let cache = RemoteClipCache::new();
        let cases = [
            ("unknown", RemoteClipErrorKind::PeerNotFound),
            ("denied", RemoteClipErrorKind::NotShared),
            ("noclip", RemoteClipErrorKind::PeerClipboardUnavailable),
            ("oldpeer", RemoteClipErrorKind::PeerUnsupported),
            ("slowpeer", RemoteClipErrorKind::PeerTimeout),
            ("broken", RemoteClipErrorKind::Other),
        ];
        for (peer, kind) in cases {
            let err = browse(&cache, &base, peer, None, None, BROWSE_TIMEOUT, None)
                .await
                .expect_err(peer);
            assert_eq!(err.kind, kind, "{peer}");
            assert_eq!(err.message, kind.message());
            assert!(!err.message.contains("internal detail"));
        }
    }

    #[tokio::test]
    async fn limit_and_query_reach_synapt_encoded() {
        use axum::extract::Query;
        use std::collections::HashMap;
        let app = Router::new().route(
            "/v1/peers/{peer_id}/clips",
            get(|Query(q): Query<HashMap<String, String>>| async move {
                let echo = format!(
                    "{}|{}",
                    q.get("limit").cloned().unwrap_or_default(),
                    q.get("query").cloned().unwrap_or_default()
                );
                Json(serde_json::json!({
                    "api_version": "1",
                    "device": { "id": "p", "name": "laptop" },
                    "fetched_at": "2026-12-01T10:05:00Z",
                    "clips": [clip_json(1, &echo, false)],
                    "truncated": false,
                }))
            }),
        );
        let base = serve(app).await;
        let snap = fetch_peer_clips(&base, "peer-1", Some(500), Some("a&b c"), BROWSE_TIMEOUT)
            .await
            .expect("fetch");
        assert_eq!(snap.clips[0].content, "50|a&b c");
    }

    #[tokio::test]
    async fn older_synapt_without_the_route_is_unsupported() {
        let base = serve(Router::new().route("/v1/health", get(|| async { "ok" }))).await;
        let err = fetch_peer_clips(&base, "peer-1", None, None, BROWSE_TIMEOUT)
            .await
            .expect_err("old synapt");
        assert_eq!(err, RemoteClipErrorKind::SynaptUnsupported);
    }

    #[tokio::test]
    async fn synapt_not_running_is_bridge_inactive() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
        let base = format!("http://{}", listener.local_addr().expect("addr"));
        drop(listener);
        let err = fetch_peer_clips(&base, "peer-1", None, None, BROWSE_TIMEOUT)
            .await
            .expect_err("down");
        assert_eq!(err, RemoteClipErrorKind::BridgeInactive);
    }

    #[tokio::test]
    async fn slow_answer_times_out() {
        let base = fake_synapt().await;
        let started = std::time::Instant::now();
        let err = fetch_peer_clips(&base, "hang", None, None, Duration::from_millis(200))
            .await
            .expect_err("slow");
        assert_eq!(err, RemoteClipErrorKind::PeerTimeout);
        assert!(started.elapsed() < Duration::from_secs(2));
    }

    #[tokio::test]
    async fn invalid_peer_id_makes_no_request() {
        // Nothing listens at this base; a request would give BridgeInactive.
        let base = "http://127.0.0.1:9";
        for bad in ["", "../v1/clips", "a b", &"x".repeat(200)] {
            let err = fetch_peer_clips(base, bad, None, None, BROWSE_TIMEOUT)
                .await
                .expect_err("invalid");
            assert_eq!(err, RemoteClipErrorKind::PeerNotFound, "{bad}");
        }
    }

    #[tokio::test]
    async fn oversized_answer_is_capped() {
        let base = fake_synapt().await;
        let snap = fetch_peer_clips(&base, "huge", Some(1000), None, BROWSE_TIMEOUT)
            .await
            .expect("fetch");
        assert!(snap.clips.len() <= synapt_core::CLIP_SNAPSHOT_MAX_LIMIT);
        assert!(snap.truncated);
        assert!(snap.clips.iter().all(|c| c.content.chars().count() <= synapt_core::CLIP_MAX_CHARS));
        assert!(serde_json::to_vec(&snap.clips).map(|v| v.len()).unwrap_or(usize::MAX)
            <= CLIP_SNAPSHOT_MAX_BYTES);
    }

    #[tokio::test]
    async fn cache_is_kept_after_a_failure() {
        let base = fake_synapt().await;
        let cache = RemoteClipCache::new();
        let first = browse(&cache, &base, "peer-1", None, None, BROWSE_TIMEOUT, None)
            .await
            .expect("browse");
        // Same peer id answered by a server that is now down.
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
        let down = format!("http://{}", listener.local_addr().expect("addr"));
        drop(listener);
        let err = browse(&cache, &down, "peer-1", None, None, BROWSE_TIMEOUT, None)
            .await
            .expect_err("down");
        assert_eq!(err.kind, RemoteClipErrorKind::BridgeInactive);
        let cached = cache.get("peer-1").expect("still cached");
        assert_eq!(cached.fetched_at, first.fetched_at);
        assert!(cached.from_cache);
    }

    #[tokio::test]
    async fn not_shared_clears_the_cached_snapshot() {
        let base = fake_synapt().await;
        let cache = RemoteClipCache::new();
        cache.store(snapshot("denied"));
        assert!(cache.get("denied").is_some());
        let err = browse(&cache, &base, "denied", None, None, BROWSE_TIMEOUT, None)
            .await
            .expect_err("denied");
        assert_eq!(err.kind, RemoteClipErrorKind::NotShared);
        assert!(cache.get("denied").is_none());
    }

    #[test]
    fn cache_holds_at_most_eight_peers() {
        let cache = RemoteClipCache::new();
        for i in 0..(MAX_CACHED_PEERS + 1) {
            cache.store(snapshot(&format!("p{i}")));
        }
        assert_eq!(cache.len(), MAX_CACHED_PEERS);
        assert!(cache.get("p0").is_none(), "oldest peer dropped");
        assert!(cache.get(&format!("p{MAX_CACHED_PEERS}")).is_some());
        // Refreshing an existing peer does not grow the cache.
        cache.store(snapshot("p3"));
        assert_eq!(cache.len(), MAX_CACHED_PEERS);
        cache.clear();
        assert_eq!(cache.len(), 0);
    }

    #[tokio::test]
    async fn cached_clip_content_rules() {
        let base = fake_synapt().await;
        let cache = RemoteClipCache::new();
        assert_eq!(
            cache.clip_content("peer-1", 1).expect_err("empty").kind,
            RemoteClipErrorKind::NoSnapshot
        );
        browse(&cache, &base, "peer-1", None, None, BROWSE_TIMEOUT, None)
            .await
            .expect("browse");
        assert_eq!(cache.clip_content("peer-1", 1).expect("clip"), "git status");
        assert_eq!(
            cache.clip_content("peer-1", 2).expect_err("cut").kind,
            RemoteClipErrorKind::ContentTruncated
        );
        assert_eq!(
            cache.clip_content("peer-1", 99).expect_err("unknown").kind,
            RemoteClipErrorKind::ClipNotFound
        );
    }

    #[test]
    fn error_serialises_for_the_ui() {
        let err: RemoteClipError = RemoteClipErrorKind::PeerTimeout.into();
        let v = serde_json::to_value(&err).expect("json");
        assert_eq!(v["kind"], "peer_timeout");
        assert_eq!(v["message"], RemoteClipErrorKind::PeerTimeout.message());
    }

    fn recording_writer() -> (
        crate::clipboard::self_copy::ClipboardWriter,
        std::sync::Arc<std::sync::Mutex<Vec<String>>>,
    ) {
        let copied = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let sink = std::sync::Arc::clone(&copied);
        let writer: crate::clipboard::self_copy::ClipboardWriter =
            std::sync::Arc::new(move |text: String| {
                sink.lock().expect("lock").push(text);
                Ok(())
            });
        (writer, copied)
    }

    #[tokio::test]
    async fn copy_uses_cached_content_and_refuses_cut_clips() {
        let base = fake_synapt().await;
        let cache = RemoteClipCache::new();
        let (writer, copied) = recording_writer();
        let err = copy_remote_clip(&cache, &writer, "peer-1", 1).await.expect_err("no cache");
        assert_eq!(err.kind, RemoteClipErrorKind::NoSnapshot);
        browse(&cache, &base, "peer-1", None, None, BROWSE_TIMEOUT, None)
            .await
            .expect("browse");
        copy_remote_clip(&cache, &writer, "peer-1", 1).await.expect("copy");
        assert_eq!(*copied.lock().expect("lock"), ["git status"]);
        let err = copy_remote_clip(&cache, &writer, "peer-1", 2).await.expect_err("cut");
        assert_eq!(err.kind, RemoteClipErrorKind::ContentTruncated);
        let err = copy_remote_clip(&cache, &writer, "peer-1", 42).await.expect_err("unknown");
        assert_eq!(err.kind, RemoteClipErrorKind::ClipNotFound);
        assert_eq!(copied.lock().expect("lock").len(), 1);
    }

    #[tokio::test]
    async fn clipboard_failure_is_typed() {
        let cache = RemoteClipCache::new();
        let mut snap = snapshot("peer-1");
        snap.clips.push(ClipSummary {
            id: 7,
            content: "text".to_string(),
            created_at: Utc::now(),
            source_label: None,
            pinned: false,
            content_truncated: false,
        });
        cache.store(snap);
        let writer: crate::clipboard::self_copy::ClipboardWriter =
            std::sync::Arc::new(|_| Err("no clipboard: secret detail".to_string()));
        let err = copy_remote_clip(&cache, &writer, "peer-1", 7).await.expect_err("fails");
        assert_eq!(err.kind, RemoteClipErrorKind::ClipboardFailed);
        assert!(!err.message.contains("secret detail"));
    }

    #[tokio::test]
    async fn browsing_and_copying_leave_the_database_untouched() {
        let tmp = crate::synapt::listener::tests::temp_db().await;
        tmp.db.insert_clip("local clip", "text", None).await.expect("insert");
        let file = tmp.dir.join("synaptclip.db");
        let before = std::fs::read(&file).expect("read db");

        let base = fake_synapt().await;
        let cache = RemoteClipCache::new();
        let (writer, _) = recording_writer();
        browse(&cache, &base, "peer-1", None, None, BROWSE_TIMEOUT, None)
            .await
            .expect("browse");
        copy_remote_clip(&cache, &writer, "peer-1", 1).await.expect("copy");
        let _ = browse(&cache, &base, "denied", None, None, BROWSE_TIMEOUT, None).await;

        let after = std::fs::read(&file).expect("read db");
        assert!(before == after, "browsing changed the database");
        assert_eq!(tmp.db.get_recent_clips(10).await.expect("recent").len(), 1);
    }
}
