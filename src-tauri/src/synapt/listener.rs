//! SynaptClip's loopback HTTP API on port 57322, called by Synapt.
//!
//! - `POST /v1/clips/receive`: a clip sent from another device.
//! - `GET /v1/clips`: recent or matching text clips for Synapt's `clip:` prefix
//!   and for trusted peers Synapt answers for.
//! - `POST /v1/clips/{id}/copy`: put a clip on the clipboard without recording
//!   it again.
//!
//! The listener always starts on launch, whether or not Synapt is running.
//! Every route refuses requests that carry an `Origin` header or a `Host` other
//! than `127.0.0.1` or `localhost` on the listener's port, and no CORS headers
//! are sent, so web pages (including DNS rebinding pages) cannot read or change
//! clipboard history. Synapt's own HTTP client sends neither.

use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::Arc;

use axum::{
    extract::{Path, Query, Request, State},
    http::{header, HeaderMap, StatusCode},
    middleware::Next,
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use chrono::{DateTime, NaiveDateTime, Utc};
use serde::{Deserialize, Serialize};
use synapt_core::{
    clamp_clip_limit, truncate_chars, ClipSnapshot, ClipSummary, CLIP_MAX_CHARS,
    CLIP_QUERY_MAX_CHARS,
};
use tokio::sync::Mutex;

use crate::clipboard::self_copy::{copy_text, ClipboardWriter, SelfCopyGuard};
use crate::dsa::SkipList;
use crate::search::engine::SearchEngine;
use crate::storage::{decode_on_worker, Clip, Db, DbError};

/// The fixed loopback port Synapt calls.
pub const LISTENER_PORT: u16 = 57322;

/// Sends an event to the UI. Lets the router run in tests without a Tauri app.
pub type EventSink = Arc<dyn Fn(&str, serde_json::Value) + Send + Sync + 'static>;

/// Body Synapt POSTs to `/v1/clips/receive`. Field names match the api-contract.
#[derive(Deserialize)]
struct ReceiveRequest {
    sender_peer_id: String,
    sender_name: String,
    content: String,
    content_type: String,
    #[allow(dead_code)]
    received_at: String,
}

/// Response SynaptClip returns to Synapt.
#[derive(Serialize)]
struct ReceiveResponse {
    status: &'static str,
}

/// Shared state for the listener's handlers.
#[derive(Clone)]
pub struct ListenerState {
    /// Clip storage.
    pub db: Arc<Db>,
    /// The search engine the panel uses, reused for `query`.
    pub search_engine: Arc<Mutex<SearchEngine>>,
    /// The ranking used to break search ties.
    pub clip_index: Arc<Mutex<SkipList>>,
    /// Notes app-initiated copies so the watcher skips them.
    pub self_copy: Arc<SelfCopyGuard>,
    /// Writes to the clipboard.
    pub clipboard: ClipboardWriter,
    /// Emits UI events.
    pub events: EventSink,
    /// Port the `Host` header must name.
    pub port: u16,
}

/// Build the listener's router. Binding is left to the caller, so tests can
/// serve it on any free port.
pub fn router(state: ListenerState) -> Router {
    Router::new()
        .route("/v1/clips/receive", post(receive_handler))
        .route("/v1/clips", get(list_clips_handler))
        .route("/v1/clips/{id}/copy", post(copy_clip_handler))
        .layer(axum::middleware::from_fn_with_state(state.port, reject_foreign_requests))
        .with_state(state)
}

/// Start the listener. Binds `127.0.0.1:57322` and serves until the process
/// exits. Logs and returns if the port cannot be bound.
pub async fn start(state: ListenerState) {
    let addr = SocketAddr::from(([127, 0, 0, 1], state.port));
    let listener = match tokio::net::TcpListener::bind(addr).await {
        Ok(l) => l,
        Err(e) => {
            tracing::error!("listener: failed to bind port {}: {e}", state.port);
            return;
        }
    };
    tracing::info!("listener: accepting requests on port {}", state.port);

    if let Err(e) = axum::serve(listener, router(state)).await {
        tracing::error!("listener: server error: {e}");
    }
}

/// A response in the contract's standard error shape.
fn api_error(status: StatusCode, error: &str, message: &str) -> Response {
    (
        status,
        Json(serde_json::json!({
            "api_version": "1",
            "error": error,
            "message": message,
        })),
    )
        .into_response()
}

/// Why a request must be refused before it reaches a handler, if it must.
fn foreign_request_reason(headers: &HeaderMap, port: u16) -> Option<&'static str> {
    if headers.contains_key(header::ORIGIN) {
        return Some("Requests from web pages are not accepted.");
    }
    let host = headers
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .map(|v| v.trim().to_ascii_lowercase());
    let allowed = [format!("127.0.0.1:{port}"), format!("localhost:{port}")];
    match host {
        Some(h) if allowed.contains(&h) => None,
        _ => Some("Only local requests to 127.0.0.1 or localhost are accepted."),
    }
}

/// Refuse requests with an `Origin` header or an unexpected `Host` with 403.
async fn reject_foreign_requests(State(port): State<u16>, req: Request, next: Next) -> Response {
    if let Some(reason) = foreign_request_reason(req.headers(), port) {
        tracing::warn!("listener: refused a request to {}", req.uri().path());
        return api_error(StatusCode::FORBIDDEN, "forbidden", reason);
    }
    next.run(req).await
}

/// Return the rejection reason when a request must be answered with 422, else
/// `None`. In v1 only non-empty text content is accepted.
fn rejection_reason(content_type: &str, content: &str) -> Option<&'static str> {
    if content_type != "text" {
        return Some("unsupported content_type");
    }
    if content.is_empty() {
        return Some("empty content");
    }
    None
}

async fn receive_handler(
    State(state): State<ListenerState>,
    Json(body): Json<ReceiveRequest>,
) -> impl IntoResponse {
    if let Some(reason) = rejection_reason(&body.content_type, &body.content) {
        tracing::debug!("listener: rejecting clip ({reason})");
        return (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(ReceiveResponse { status: "rejected" }),
        )
            .into_response();
    }

    let result = state
        .db
        .insert_received_clip(&body.content, &body.sender_peer_id, &body.sender_name)
        .await;

    match result {
        Ok(clip_id) => {
            tracing::info!(
                "listener: clip {clip_id} received from {} ({})",
                body.sender_name,
                body.sender_peer_id
            );
            (state.events)(
                "clip-received",
                serde_json::json!({
                    "clip_id": clip_id,
                    "sender_name": body.sender_name,
                    "content": body.content,
                }),
            );
            (StatusCode::OK, Json(ReceiveResponse { status: "accepted" })).into_response()
        }
        Err(e) => {
            tracing::error!("listener: db insert failed: {e}");
            (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(ReceiveResponse { status: "error" }),
            )
                .into_response()
        }
    }
}

/// Parse `limit` and `query`. A missing or invalid limit means the default and
/// is clamped to the core caps; the query is trimmed and cut to its cap.
fn list_params(params: &HashMap<String, String>) -> (usize, Option<String>) {
    let limit = params.get("limit").and_then(|v| v.trim().parse::<usize>().ok());
    let query = params
        .get("query")
        .map(|q| q.trim())
        .filter(|q| !q.is_empty())
        .map(|q| truncate_chars(q, CLIP_QUERY_MAX_CHARS).0);
    (clamp_clip_limit(limit), query)
}

/// Parse a stored `created_at`: SQLite's `YYYY-MM-DD HH:MM:SS` in UTC, or RFC 3339.
pub fn parse_created_at(value: &str) -> DateTime<Utc> {
    if let Ok(naive) = NaiveDateTime::parse_from_str(value, "%Y-%m-%d %H:%M:%S") {
        return naive.and_utc();
    }
    match DateTime::parse_from_rfc3339(value) {
        Ok(dt) => dt.with_timezone(&Utc),
        Err(_) => {
            tracing::debug!("listener: unreadable created_at, using the epoch");
            DateTime::UNIX_EPOCH
        }
    }
}

/// Where a clip came from: the sending device for received clips, else "local".
pub fn source_label(clip: &Clip) -> String {
    if clip.source_app.as_deref() == Some("synapt") {
        clip.sender_name
            .as_deref()
            .map(str::trim)
            .filter(|n| !n.is_empty())
            .unwrap_or("another device")
            .to_string()
    } else {
        "local".to_string()
    }
}

/// A clip as the contract lists it, cut to the per-clip character cap.
fn to_summary(clip: Clip) -> ClipSummary {
    let (content, cut) = truncate_chars(&clip.content, CLIP_MAX_CHARS);
    ClipSummary {
        id: clip.id,
        created_at: parse_created_at(&clip.created_at),
        source_label: Some(source_label(&clip)),
        pinned: clip.pinned,
        content,
        content_truncated: cut,
    }
}

/// Newest text clips, or the best matches for `query` in search order, with
/// every core cap applied. Performs no database writes.
pub async fn build_clip_list(
    state: &ListenerState,
    limit: usize,
    query: Option<&str>,
) -> Result<ClipSnapshot, DbError> {
    let (clips, more) = match query {
        None => {
            let fetch = i64::try_from(limit).unwrap_or(i64::MAX).saturating_add(1);
            let rows = state.db.get_recent_text_encoded(fetch).await?;
            let mut clips = decode_on_worker(rows).await?;
            let more = clips.len() > limit;
            clips.truncate(limit);
            (clips, more)
        }
        Some(q) => {
            let mut ranked = crate::search::ranked::ranked_search(
                &state.db,
                &state.search_engine,
                &state.clip_index,
                q,
            )
            .await?;
            let mut clips = Vec::new();
            let mut more = false;
            for result in &ranked.results {
                let Some(clip) = ranked.clips.remove(&result.clip_id) else {
                    continue;
                };
                if clip.content_type != "text" {
                    continue;
                }
                if clips.len() == limit {
                    more = true;
                    break;
                }
                clips.push(clip);
            }
            (clips, more)
        }
    };

    let mut snapshot = ClipSnapshot {
        clips: clips.into_iter().map(to_summary).collect(),
        truncated: more,
        fetched_at: Utc::now(),
    };
    snapshot.enforce_caps(limit);
    Ok(snapshot)
}

/// GET /v1/clips: recent or matching text clips.
async fn list_clips_handler(
    State(state): State<ListenerState>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    let (limit, query) = list_params(&params);
    match build_clip_list(&state, limit, query.as_deref()).await {
        Ok(snapshot) => (
            StatusCode::OK,
            Json(serde_json::json!({
                "api_version": "1",
                "clips": snapshot.clips,
                "truncated": snapshot.truncated,
            })),
        )
            .into_response(),
        Err(e) => {
            tracing::warn!("listener: clip list failed: {e}");
            api_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal_error",
                "Could not read clip history.",
            )
        }
    }
}

/// POST /v1/clips/{id}/copy: copy a stored clip without recording it again.
async fn copy_clip_handler(State(state): State<ListenerState>, Path(id): Path<String>) -> Response {
    let not_found = || {
        api_error(StatusCode::NOT_FOUND, "clip_not_found", "No clip with that id exists.")
    };
    let Ok(id) = id.trim().parse::<i64>() else {
        return not_found();
    };
    let clip = match state.db.get_clip_by_id(id).await {
        Ok(Some(clip)) if clip.deleted_at.is_none() && clip.content_type == "text" => clip,
        Ok(_) => return not_found(),
        Err(e) => {
            tracing::warn!("listener: clip lookup failed: {e}");
            return api_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal_error",
                "Could not read clip history.",
            );
        }
    };
    match copy_text(&state.self_copy, &state.clipboard, clip.content).await {
        Ok(()) => {
            tracing::info!("listener: clip {id} copied for Synapt");
            (
                StatusCode::OK,
                Json(serde_json::json!({ "api_version": "1", "status": "copied" })),
            )
                .into_response()
        }
        Err(e) => {
            tracing::warn!("listener: clipboard write failed: {e}");
            api_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "clipboard_failed",
                "Could not put the clip on the clipboard.",
            )
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// A database in its own temp directory, removed on drop.
    pub(crate) struct TempDb {
        pub db: Arc<Db>,
        pub dir: std::path::PathBuf,
    }

    impl Drop for TempDb {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    /// Build a fresh on-disk database in a unique temp directory.
    pub(crate) async fn temp_db() -> TempDb {
        let dir = std::env::temp_dir().join(format!(
            "synaptclip-test-{}-{}",
            std::process::id(),
            rand::random::<u64>()
        ));
        let db = Db::new(&dir).await.expect("temp db");
        TempDb { db: Arc::new(db), dir }
    }

    /// A test harness: listener state over a temp database, a recording
    /// clipboard and a recording event sink.
    pub(crate) struct Harness {
        pub tmp: TempDb,
        pub state: ListenerState,
        pub copied: Arc<std::sync::Mutex<Vec<String>>>,
        pub events: Arc<std::sync::Mutex<Vec<String>>>,
    }

    impl Harness {
        pub(crate) async fn new() -> Self {
            Self::with_writer_result(Ok(())).await
        }

        async fn with_writer_result(result: Result<(), String>) -> Self {
            let tmp = temp_db().await;
            let copied = Arc::new(std::sync::Mutex::new(Vec::new()));
            let events = Arc::new(std::sync::Mutex::new(Vec::new()));
            let copied_w = Arc::clone(&copied);
            let events_w = Arc::clone(&events);
            let state = ListenerState {
                db: Arc::clone(&tmp.db),
                search_engine: Arc::new(Mutex::new(SearchEngine::new())),
                clip_index: Arc::new(Mutex::new(SkipList::new())),
                self_copy: Arc::new(SelfCopyGuard::new()),
                clipboard: Arc::new(move |text: String| {
                    copied_w.lock().expect("lock").push(text);
                    result.clone()
                }),
                events: Arc::new(move |name: &str, _| {
                    events_w.lock().expect("lock").push(name.to_string());
                }),
                port: 0,
            };
            Self { tmp, state, copied, events }
        }

        /// Insert a local clip and index it the way capture does.
        pub(crate) async fn add(&self, content: &str) -> i64 {
            let clip = self.state.db.insert_clip(content, "text", None).await.expect("insert");
            self.state.search_engine.lock().await.index_clip(clip.id, content);
            self.state
                .clip_index
                .lock()
                .await
                .insert(crate::clip_score(&clip.created_at, false), clip.id);
            clip.id
        }

        /// Serve the router on a free port and return its base URL.
        async fn serve(&mut self) -> String {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("bind");
            let addr = listener.local_addr().expect("addr");
            self.state.port = addr.port();
            let app = router(self.state.clone());
            tokio::spawn(async move {
                let _ = axum::serve(listener, app).await;
            });
            format!("http://{addr}")
        }
    }

    async fn get_json(url: &str) -> (u16, serde_json::Value) {
        let resp = reqwest::get(url).await.expect("request");
        let status = resp.status().as_u16();
        (status, resp.json().await.expect("json"))
    }

    async fn post_json(url: &str) -> (u16, serde_json::Value) {
        let resp = reqwest::Client::new()
            .post(url)
            .header("Content-Type", "application/json")
            .body("{}")
            .send()
            .await
            .expect("request");
        let status = resp.status().as_u16();
        (status, resp.json().await.expect("json"))
    }

    fn contents(v: &serde_json::Value) -> Vec<String> {
        v["clips"]
            .as_array()
            .expect("clips")
            .iter()
            .map(|c| c["content"].as_str().unwrap_or_default().to_string())
            .collect()
    }

    #[tokio::test]
    async fn insert_received_clip_tags_source_app_synapt() {
        let tmp = temp_db().await;
        let id = tmp
            .db
            .insert_received_clip("hello from peer", "peer-1", "laptop")
            .await
            .expect("insert");
        let clip = tmp.db.get_clip_by_id(id).await.expect("query").expect("exists");
        assert_eq!(clip.source_app.as_deref(), Some("synapt"));
        assert_eq!(clip.content, "hello from peer");
        assert_eq!(clip.content_type, "text");
    }

    #[test]
    fn rejects_non_text_content_type() {
        assert!(rejection_reason("image", "data").is_some());
    }

    #[test]
    fn rejects_empty_content() {
        assert!(rejection_reason("text", "").is_some());
    }

    #[test]
    fn accepts_valid_text() {
        assert!(rejection_reason("text", "hello").is_none());
    }

    #[tokio::test]
    async fn listener_is_loopback_bindable() {
        assert_eq!(LISTENER_PORT, 57322);
        // Use an assigned port so the test also works while SynaptClip is running.
        let addr = SocketAddr::from(([127, 0, 0, 1], 0));
        let listener = tokio::net::TcpListener::bind(addr).await.expect("bind");
        let bound = listener.local_addr().expect("local addr");
        assert_ne!(bound.port(), 0);
        assert!(bound.ip().is_loopback());
        let connect = tokio::net::TcpStream::connect(bound).await;
        assert!(connect.is_ok());
    }

    #[test]
    fn list_params_are_lenient_and_capped() {
        let mut p = HashMap::new();
        assert_eq!(list_params(&p), (synapt_core::CLIP_SNAPSHOT_DEFAULT_LIMIT, None));
        p.insert("limit".to_string(), "abc".to_string());
        p.insert("query".to_string(), "   ".to_string());
        assert_eq!(list_params(&p), (synapt_core::CLIP_SNAPSHOT_DEFAULT_LIMIT, None));
        p.insert("limit".to_string(), "0".to_string());
        assert_eq!(list_params(&p).0, synapt_core::CLIP_SNAPSHOT_DEFAULT_LIMIT);
        p.insert("limit".to_string(), "9999".to_string());
        p.insert("query".to_string(), "q".repeat(500));
        let (limit, query) = list_params(&p);
        assert_eq!(limit, synapt_core::CLIP_SNAPSHOT_MAX_LIMIT);
        assert_eq!(query.map(|q| q.chars().count()), Some(CLIP_QUERY_MAX_CHARS));
    }

    #[test]
    fn created_at_parses_sqlite_and_rfc3339() {
        let a = parse_created_at("2026-12-01 10:00:00");
        assert_eq!(a.to_rfc3339(), "2026-12-01T10:00:00+00:00");
        let b = parse_created_at("2026-12-01T10:00:00Z");
        assert_eq!(a, b);
        assert_eq!(parse_created_at("garbage"), DateTime::UNIX_EPOCH);
    }

    #[test]
    fn host_and_origin_rules() {
        let mut h = HeaderMap::new();
        assert!(foreign_request_reason(&h, 57322).is_some(), "missing Host");
        h.insert(header::HOST, "127.0.0.1:57322".parse().expect("hv"));
        assert!(foreign_request_reason(&h, 57322).is_none());
        h.insert(header::HOST, "LOCALHOST:57322".parse().expect("hv"));
        assert!(foreign_request_reason(&h, 57322).is_none());
        h.insert(header::HOST, "localhost".parse().expect("hv"));
        assert!(foreign_request_reason(&h, 57322).is_some(), "port required");
        h.insert(header::HOST, "evil.example:57322".parse().expect("hv"));
        assert!(foreign_request_reason(&h, 57322).is_some());
        h.insert(header::HOST, "127.0.0.1:57322".parse().expect("hv"));
        h.insert(header::ORIGIN, "null".parse().expect("hv"));
        assert!(foreign_request_reason(&h, 57322).is_some());
    }

    #[tokio::test]
    async fn empty_history_lists_nothing() {
        let mut h = Harness::new().await;
        let base = h.serve().await;
        let (status, v) = get_json(&format!("{base}/v1/clips")).await;
        assert_eq!(status, 200);
        assert_eq!(v["api_version"], "1");
        assert_eq!(v["clips"].as_array().map(Vec::len), Some(0));
        assert_eq!(v["truncated"], false);
    }

    #[tokio::test]
    async fn list_is_newest_first_with_contract_fields() {
        let mut h = Harness::new().await;
        h.add("first").await;
        h.add("second").await;
        let pinned = h.add("third").await;
        h.state.db.toggle_pin(pinned).await.expect("pin");
        h.state
            .db
            .insert_received_clip("from the laptop", "peer-1", "laptop")
            .await
            .expect("received");
        let base = h.serve().await;
        let (status, v) = get_json(&format!("{base}/v1/clips")).await;
        assert_eq!(status, 200);
        assert_eq!(contents(&v), ["from the laptop", "third", "second", "first"]);
        let clips = v["clips"].as_array().expect("clips");
        assert_eq!(clips[0]["source_label"], "laptop");
        assert_eq!(clips[1]["source_label"], "local");
        assert_eq!(clips[1]["pinned"], true);
        assert_eq!(clips[2]["pinned"], false);
        assert_eq!(clips[1]["content_truncated"], false);
        assert!(clips[1]["id"].is_i64());
        let created = clips[1]["created_at"].as_str().expect("created_at");
        assert!(DateTime::parse_from_rfc3339(created).is_ok(), "{created}");
        assert_eq!(v["truncated"], false);
    }

    #[tokio::test]
    async fn limit_is_clamped_and_marks_truncated() {
        let mut h = Harness::new().await;
        for i in 0..60 {
            h.add(&format!("clip number {i}")).await;
        }
        let base = h.serve().await;
        let (_, v) = get_json(&format!("{base}/v1/clips?limit=1000")).await;
        assert_eq!(v["clips"].as_array().map(Vec::len), Some(synapt_core::CLIP_SNAPSHOT_MAX_LIMIT));
        assert_eq!(v["truncated"], true);
        let (_, v) = get_json(&format!("{base}/v1/clips?limit=abc")).await;
        assert_eq!(v["clips"].as_array().map(Vec::len), Some(synapt_core::CLIP_SNAPSHOT_DEFAULT_LIMIT));
        let (_, v) = get_json(&format!("{base}/v1/clips?limit=3")).await;
        assert_eq!(contents(&v), ["clip number 59", "clip number 58", "clip number 57"]);
        assert_eq!(v["truncated"], true);
    }

    #[tokio::test]
    async fn query_reuses_search() {
        let mut h = Harness::new().await;
        h.add("git status").await;
        h.add("cargo build --release").await;
        h.add("git log --oneline").await;
        let base = h.serve().await;
        let (status, v) = get_json(&format!("{base}/v1/clips?query=git")).await;
        assert_eq!(status, 200);
        let mut found = contents(&v);
        found.sort();
        assert_eq!(found, ["git log --oneline", "git status"]);
        let (_, v) = get_json(&format!("{base}/v1/clips?query=git&limit=1")).await;
        assert_eq!(contents(&v).len(), 1);
        assert_eq!(v["truncated"], true);
        let (_, v) = get_json(&format!("{base}/v1/clips?query=%20%20")).await;
        assert_eq!(contents(&v).len(), 3, "blank query lists recent clips");
    }

    #[tokio::test]
    async fn long_clip_is_cut_and_flagged() {
        let mut h = Harness::new().await;
        h.add(&"a".repeat(CLIP_MAX_CHARS + 50)).await;
        h.add("short").await;
        let base = h.serve().await;
        let (_, v) = get_json(&format!("{base}/v1/clips")).await;
        let clips = v["clips"].as_array().expect("clips");
        assert_eq!(clips[1]["content"].as_str().map(|c| c.chars().count()), Some(CLIP_MAX_CHARS));
        assert_eq!(clips[1]["content_truncated"], true);
        assert_eq!(clips[0]["content_truncated"], false);
        assert_eq!(v["truncated"], false);
    }

    #[tokio::test]
    async fn whole_payload_is_trimmed_to_the_byte_cap() {
        let mut h = Harness::new().await;
        // Three bytes per character, so 50 full clips are far over the cap.
        let heavy = "\u{4E2D}".repeat(CLIP_MAX_CHARS);
        for _ in 0..50 {
            h.add(&heavy).await;
        }
        let base = h.serve().await;
        let resp = reqwest::get(format!("{base}/v1/clips?limit=50")).await.expect("request");
        let body = resp.bytes().await.expect("body");
        assert!(body.len() <= synapt_core::CLIP_SNAPSHOT_MAX_BYTES, "{} bytes", body.len());
        let v: serde_json::Value = serde_json::from_slice(&body).expect("json");
        let n = v["clips"].as_array().map(Vec::len).unwrap_or(0);
        assert!(n > 0 && n < 50, "{n} clips");
        assert_eq!(v["truncated"], true);
    }

    #[tokio::test]
    async fn listing_writes_nothing() {
        let mut h = Harness::new().await;
        h.add("one").await;
        h.add("two").await;
        let mode: String = sqlx::query_scalar("PRAGMA journal_mode")
            .fetch_one(h.tmp.db.pool())
            .await
            .expect("journal mode");
        assert_eq!(mode.to_ascii_lowercase(), "delete");
        let file = h.tmp.dir.join("synaptclip.db");
        let before = std::fs::read(&file).expect("read db");
        let base = h.serve().await;
        for url in [format!("{base}/v1/clips"), format!("{base}/v1/clips?query=one")] {
            let (status, _) = get_json(&url).await;
            assert_eq!(status, 200);
        }
        let after = std::fs::read(&file).expect("read db");
        assert!(before == after, "the database file changed during listing");
        assert!(!h.tmp.dir.join("synaptclip.db-journal").exists());
    }

    #[tokio::test]
    async fn copy_puts_clip_on_clipboard_and_guards_it() {
        let mut h = Harness::new().await;
        let id = h.add("copy me").await;
        let base = h.serve().await;
        let (status, v) = post_json(&format!("{base}/v1/clips/{id}/copy")).await;
        assert_eq!(status, 200);
        assert_eq!(v, serde_json::json!({ "api_version": "1", "status": "copied" }));
        assert_eq!(*h.copied.lock().expect("lock"), ["copy me"]);
        // The capture this copy causes is skipped exactly once.
        assert!(h.state.self_copy.take_if_self_copy("copy me"));
        assert!(!h.state.self_copy.take_if_self_copy("copy me"));
    }

    #[tokio::test]
    async fn copy_unknown_or_deleted_clip_is_not_found() {
        let mut h = Harness::new().await;
        let deleted = h.add("gone").await;
        h.state.db.soft_delete_clip(deleted).await.expect("delete");
        let base = h.serve().await;
        for path in ["999999", "abc", &deleted.to_string()] {
            let (status, v) = post_json(&format!("{base}/v1/clips/{path}/copy")).await;
            assert_eq!(status, 404, "{path}");
            assert_eq!(v["api_version"], "1");
            assert_eq!(v["error"], "clip_not_found");
            assert!(v["message"].as_str().is_some_and(|m| !m.is_empty()));
        }
        assert!(h.copied.lock().expect("lock").is_empty());
    }

    #[tokio::test]
    async fn clipboard_failure_uses_the_error_shape() {
        let mut h = Harness::with_writer_result(Err("no clipboard".to_string())).await;
        let id = h.add("text").await;
        let base = h.serve().await;
        let (status, v) = post_json(&format!("{base}/v1/clips/{id}/copy")).await;
        assert_eq!(status, 500);
        assert_eq!(v["error"], "clipboard_failed");
        assert!(!h.state.self_copy.take_if_self_copy("text"));
    }

    #[tokio::test]
    async fn wrong_host_and_origin_are_refused() {
        let mut h = Harness::new().await;
        h.add("secret").await;
        let base = h.serve().await;
        let port = h.state.port;
        let client = reqwest::Client::new();

        let resp = client
            .get(format!("{base}/v1/clips"))
            .header("Host", format!("evil.example:{port}"))
            .send()
            .await
            .expect("request");
        assert_eq!(resp.status().as_u16(), 403);
        let v: serde_json::Value = resp.json().await.expect("json");
        assert_eq!(v["error"], "forbidden");
        assert_eq!(v["api_version"], "1");

        let resp = client
            .get(format!("{base}/v1/clips"))
            .header("Origin", "https://evil.example")
            .send()
            .await
            .expect("request");
        assert_eq!(resp.status().as_u16(), 403);
        assert!(resp.headers().get("access-control-allow-origin").is_none());

        let resp = client
            .post(format!("{base}/v1/clips/1/copy"))
            .header("Origin", "https://evil.example")
            .send()
            .await
            .expect("request");
        assert_eq!(resp.status().as_u16(), 403);
        assert!(h.copied.lock().expect("lock").is_empty());

        let resp = client
            .get(format!("{base}/v1/clips"))
            .header("Host", format!("localhost:{port}"))
            .send()
            .await
            .expect("request");
        assert_eq!(resp.status().as_u16(), 200);
    }

    #[tokio::test]
    async fn receive_accepts_synapts_webhook_and_refuses_web_pages() {
        let mut h = Harness::new().await;
        let base = h.serve().await;
        let client = reqwest::Client::new();
        let body = serde_json::json!({
            "sender_peer_id": "peer-1",
            "sender_name": "laptop",
            "content": "sent over",
            "content_type": "text",
            "received_at": "2026-12-01T10:00:00Z",
        });
        // The same request Synapt's webhook makes: JSON, no Origin, Host 127.0.0.1.
        let resp = client
            .post(format!("{base}/v1/clips/receive"))
            .header("Content-Type", "application/json")
            .body(body.to_string())
            .send()
            .await
            .expect("request");
        assert_eq!(resp.status().as_u16(), 200);
        assert_eq!(*h.events.lock().expect("lock"), ["clip-received"]);

        let resp = client
            .post(format!("{base}/v1/clips/receive"))
            .header("Content-Type", "application/json")
            .header("Origin", "https://evil.example")
            .body(body.to_string())
            .send()
            .await
            .expect("request");
        assert_eq!(resp.status().as_u16(), 403);
        let recent = h.state.db.get_recent_clips(10).await.expect("recent");
        assert_eq!(recent.len(), 1, "only the webhook's clip was stored");
    }
}
