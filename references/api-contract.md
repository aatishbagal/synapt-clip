# Synapt — SynaptClip API Contract

---

## Overview

Synapt exposes a local HTTP API when running. SynaptClip consumes this API to enable cross-device clipboard features. Neither app hard-depends on the other. SynaptClip uses this API at runtime only, with graceful fallback when Synapt is not present.

This document is the authoritative reference for SynaptClip developers. The Synapt team owns and implements these endpoints. The SynaptClip team codes against this contract.

---

## Conventions

- Base URL: `http://127.0.0.1:57321`
- All request and response bodies are JSON
- All timestamps are ISO 8601 UTC strings
- API version is included in every response as `"api_version": "1"`
- Endpoints are versioned under `/v1/`
- The server is only available when Synapt is running. SynaptClip must handle connection errors gracefully.

---

## Port

Synapt listens on `127.0.0.1:57321` (loopback only, never exposed to the network).

The port `57321` is fixed. If it is in use, Synapt should log an error and disable the API — not pick a random port. SynaptClip always connects to `57321` and does not need to discover the port.

---

## Authentication

No authentication is required. The API is loopback-only and accessible only to processes on the same machine. If the user is running Synapt, they are authorized to call the API.

From 0.7.0, every route refuses with `403` and `"error": "forbidden"` any request that carries an `Origin` header, or whose `Host` header is not `127.0.0.1:57321` or `localhost:57321`. This is the same rule as SynaptClip's port (see "Local API security" below) and keeps web pages, including DNS rebinding pages, out. SynaptClip's HTTP client is unaffected.

---

## Versioning

The API follows a simple integer version. This document describes v1. Breaking changes increment the version. SynaptClip should check the `api_version` field on `/v1/health` before using other endpoints and display a warning if the version is higher than expected.

---

## Endpoints

---

### GET /v1/health

Check whether Synapt is running and retrieve API metadata.

SynaptClip polls this endpoint on startup and periodically (every 10 seconds) to detect whether Synapt is running. If this request fails or times out, Synapt is considered offline and integration features are disabled.

#### Request

No body.

#### Response

```json
{
  "api_version": "1",
  "synapt_version": "0.5.0",
  "status": "ok"
}
```

#### Status codes

| Code | Meaning |
|---|---|
| 200 | Synapt is running |
| Any error or timeout | Synapt is not running or API is disabled |

---

### GET /v1/peers

Return the list of currently discovered peers on the LAN.

SynaptClip uses this to populate the "Send to device" list in the panel.

#### Request

No body.

#### Response

```json
{
  "api_version": "1",
  "peers": [
    {
      "id": "peer-uuid-string",
      "name": "aatish-laptop",
      "ip": "192.168.1.42",
      "port": 54321,
      "online": true,
      "last_seen": "2025-03-14T10:22:00Z"
    }
  ]
}
```

#### Peer object fields

| Field | Type | Description |
|---|---|---|
| id | string | Stable UUID for this peer, persisted across sessions |
| name | string | Hostname or user-configured display name |
| ip | string | IPv4 address |
| port | integer | Synapt transfer port on the peer device |
| online | boolean | Whether the peer was seen in the last 30 seconds |
| last_seen | string | ISO 8601 UTC timestamp of last discovery response |

#### Status codes

| Code | Meaning |
|---|---|
| 200 | Success, peers list returned (may be empty) |
| 503 | Synapt discovery service is not running |

---

### POST /v1/clips/send

Send text content to a peer device via Synapt's P2P transfer layer. Synapt wraps the content as a temporary file and sends it using its existing transfer mechanism.

SynaptClip calls this when the user selects "Send to device" from a clip's context menu.

#### Request

```json
{
  "peer_id": "peer-uuid-string",
  "content": "the text content of the clipboard entry",
  "content_type": "text"
}
```

#### Request fields

| Field | Type | Required | Description |
|---|---|---|---|
| peer_id | string | Yes | The `id` field from the peers list |
| content | string | Yes | The clipboard content to send |
| content_type | string | Yes | Always `"text"` in v1 |

#### Response

```json
{
  "api_version": "1",
  "transfer_id": "transfer-uuid-string",
  "status": "queued"
}
```

The transfer is asynchronous. `status: "queued"` means Synapt has accepted the request and will attempt the transfer. SynaptClip does not need to poll for completion in v1 — it is fire-and-forget from SynaptClip's perspective.

#### Status codes

| Code | Meaning |
|---|---|
| 202 | Transfer queued |
| 404 | Peer not found or no longer online |
| 422 | Invalid request body |
| 503 | Transfer service not available |

---

### POST /v1/clips/receive (Webhook — Synapt calls SynaptClip)

This endpoint is implemented by SynaptClip, not Synapt. When Synapt receives content sent from a remote peer's SynaptClip instance, it forwards the content to the local SynaptClip by POSTing to this endpoint.

SynaptClip listens on `http://127.0.0.1:57322` for incoming content from Synapt.

#### SynaptClip's listener port: `57322`

Synapt always posts to `127.0.0.1:57322` when delivering received content.

#### Request (Synapt sends this to SynaptClip)

```json
{
  "sender_peer_id": "peer-uuid-string",
  "sender_name": "aatish-laptop",
  "content": "the text content received from the remote device",
  "content_type": "text",
  "received_at": "2025-03-14T10:22:00Z"
}
```

#### Response (SynaptClip returns this to Synapt)

```json
{
  "status": "accepted"
}
```

#### Status codes (SynaptClip returns)

| Code | Meaning |
|---|---|
| 200 | SynaptClip accepted and stored the clip |
| 403 | The request carried an `Origin` header or an unexpected `Host` (see "Local API security" below) |
| 415 or 422 | The body is not JSON, misses a field, has a `content_type` other than `"text"`, or has empty `content` |
| 503 | SynaptClip is running but cannot accept clips at this time |
| Any error or timeout | SynaptClip is not running, Synapt should discard |

---

## Clipboard access (added in 0.7.0)

The three endpoints below are additive within `api_version` `"1"`. Existing endpoints are unchanged, and a client that does not use the new ones is unaffected. An older SynaptClip answers `404` for the two SynaptClip routes, and Synapt treats that as "this SynaptClip cannot share clips yet".

### Caps

Every hop applies the same limits, defined in `synapt-core` (`types::clip_snapshot`). Neither side trusts the other to have trimmed the payload.

| Constant | Value | Meaning |
|---|---|---|
| `CLIP_SNAPSHOT_DEFAULT_LIMIT` | 20 | Clips returned when `limit` is missing, zero or not a number |
| `CLIP_SNAPSHOT_MAX_LIMIT` | 50 | Most clips in one response; larger `limit` values are clamped |
| `CLIP_MAX_CHARS` | 10,000 | Most characters of one clip's `content`; longer clips are cut and marked `content_truncated: true` |
| `CLIP_SNAPSHOT_MAX_BYTES` | 524,288 | Largest serialized clip list; clips are dropped from the end until it fits, and `truncated` is set |
| `CLIP_QUERY_MAX_CHARS` | 200 | Longest `query` honoured; longer queries are cut to this length |

### Clip object

```json
{
  "id": 42,
  "content": "git log --oneline -n 20",
  "created_at": "2026-12-01T10:00:00Z",
  "source_label": "local",
  "pinned": false,
  "content_truncated": false
}
```

| Field | Type | Description |
|---|---|---|
| id | integer | SynaptClip's clip id, meaningful only on the device that owns the clip |
| content | string | Clip text, at most `CLIP_MAX_CHARS` characters |
| created_at | string | ISO 8601 UTC capture time |
| source_label | string or null | SynaptClip sends `"local"` for clips captured on the device, or the sending device's name for clips received through Synapt. Readers must accept `null` |
| pinned | boolean | Whether the user pinned the clip |
| content_truncated | boolean | True when `content` was cut to fit the caps. SynaptClip always sends it; readers treat a missing value as false |

Only text clips are listed. Image and file clips are never included, and deleted clips never appear.

### Local API security (port 57322)

Every route on SynaptClip's port, including `POST /v1/clips/receive`, refuses with `403` and the standard error shape (`"error": "forbidden"`):

- any request that carries an `Origin` header, and
- any request whose `Host` header is not `127.0.0.1:57322` or `localhost:57322` (case-insensitive), including a missing `Host`.

No CORS headers are ever sent. Together this keeps web pages, including DNS rebinding pages, from reading or changing clipboard history. Synapt's HTTP client sends `Host: 127.0.0.1:57322` and no `Origin`, so it is unaffected.

---

### GET /v1/clips (SynaptClip, port 57322)

Synapt calls this when the user types after the `clip:` prefix in the overlay, and when a trusted peer that has been granted access asks for this device's clipboard. It is called on demand only, never polled. Serving it never writes to SynaptClip's database.

#### Request

`GET http://127.0.0.1:57322/v1/clips?limit=20&query=git`

| Parameter | Required | Description |
|---|---|---|
| limit | No | Number of clips wanted, clamped to `1..=CLIP_SNAPSHOT_MAX_LIMIT`. Missing, zero or not a number means `CLIP_SNAPSHOT_DEFAULT_LIMIT`; it is never an error |
| query | No | Text to search for, trimmed and cut to `CLIP_QUERY_MAX_CHARS`. Empty or missing returns the most recent clips |

#### Ordering

- Without `query`: newest first. Clips captured in the same second are ordered by id, newest first. Pinned clips are not moved to the top.
- With `query`: the same search as SynaptClip's own search box, over its 500 newest clips. Matching is case-insensitive. Prefix matches (on the first 200 characters) score highest, then substring matches (on the first 500 characters), then, only when neither finds anything, fuzzy matches. Pinned clips get a large bonus and the 20 newest clips a small one. Ties follow SynaptClip's recency ranking.

#### Response

```json
{
  "api_version": "1",
  "clips": [ { "id": 42, "content": "...", "created_at": "2026-12-01T10:00:00Z", "source_label": "local", "pinned": false, "content_truncated": false } ],
  "truncated": false
}
```

`truncated` is true when more clips matched than were returned, or when the size cap dropped clips. Synapt re-applies every cap to what it receives.

#### Status codes

| Code | Meaning |
|---|---|
| 200 | Success, clip list returned (may be empty) |
| 403 with `"error": "forbidden"` | `Origin` header present or unexpected `Host` |
| 500 with `"error": "internal_error"` | Clip history could not be read |
| 404 | Older SynaptClip without this route; Synapt reports `unsupported` |
| Connection refused | SynaptClip is not running; Synapt reports `not_running` |

Synapt waits 1.5 seconds for its own overlay and 2 seconds when answering a peer.

---

### POST /v1/clips/{id}/copy (SynaptClip, port 57322)

Put clip `{id}` on the system clipboard through SynaptClip's own copy path. SynaptClip notes the text before writing it and skips the first matching clipboard change its watcher reports within 5 seconds, so the copy is not recorded as a new clip and history is not changed.

#### Request

`POST http://127.0.0.1:57322/v1/clips/42/copy`. The body is ignored; Synapt sends `{}`.

#### Response

```json
{ "api_version": "1", "status": "copied" }
```

#### Status codes

| Code | Meaning |
|---|---|
| 200 | Clip copied |
| 404 with `"error": "clip_not_found"` | No live text clip with that id (unknown, deleted since it was listed, or not a number) |
| 500 with `"error": "clipboard_failed"` | The clipboard could not be written |
| 500 with `"error": "internal_error"` | Clip history could not be read |
| 403 with `"error": "forbidden"` | `Origin` header present or unexpected `Host` |
| 404 without a JSON error body | Older SynaptClip without this route; Synapt reports `unsupported` |

Synapt accepts any `2xx` as success.

---

### GET /v1/peers/{peer_id}/clips (Synapt, port 57321)

Fetch a trusted peer's recent clips over Synapt's encrypted peer session. SynaptClip calls this to show another device's clipboard. The peer answers only if its user turned on "share with all devices" or granted this device access. Access is off by default and is removed when either device revokes the pairing.

The request goes through the same loopback, `Host` and `Origin` checks as every other endpoint on port 57321.

#### Request

`GET http://127.0.0.1:57321/v1/peers/{peer_id}/clips?limit=20&query=git`

| Parameter | Required | Description |
|---|---|---|
| peer_id | Yes (path) | The `id` from `GET /v1/peers` |
| limit | No | As for `GET /v1/clips`; invalid values mean the default |
| query | No | As for `GET /v1/clips` |

#### Response

```json
{
  "api_version": "1",
  "device": { "id": "peer-uuid-string", "name": "aatish-laptop" },
  "fetched_at": "2026-12-01T10:05:00Z",
  "clips": [ { "id": 42, "content": "...", "created_at": "2026-12-01T10:00:00Z", "source_label": "Terminal", "pinned": false, "content_truncated": false } ],
  "truncated": false
}
```

Clip ids belong to the peer. To keep a clip, SynaptClip stores its `content` locally; it cannot copy by id across devices.

#### Status codes and errors

Errors use the standard error shape below.

| Code | error | Meaning |
|---|---|---|
| 200 | | Success, clip list returned (may be empty) |
| 404 | `peer_not_found` | The device is not trusted, or not online |
| 403 | `not_shared` | The peer has not shared its clipboard with this device (or no longer trusts it) |
| 502 | `peer_clipboard_unavailable` | SynaptClip is not running on the peer, or is too old to list clips |
| 502 | `peer_unsupported` | The peer runs a Synapt older than 0.7.0 |
| 502 | `peer_request_failed` | Any other failure talking to the peer |
| 504 | `peer_timeout` | The peer did not answer within 5 seconds |

The peer never sends internal error details or clip content in a denial, and it logs only the requesting device and the outcome.

#### How SynaptClip uses it

SynaptClip calls this route only when the user browses another device, with a 6 second timeout (Synapt allows the peer 5). It sends `limit` (clamped) and `query` (trimmed, cut to `CLIP_QUERY_MAX_CHARS`, URL-encoded), and only for a `peer_id` made of letters, digits, `-` and `_`, at most 128 characters; anything else is answered locally as `peer_not_found` without a request. It re-applies every cap to the response and refuses a body over four times `CLIP_SNAPSHOT_MAX_BYTES`.

Failures reach SynaptClip's UI as one of these kinds, mapped from the `error` field first and the status code second, each with a fixed message:

| Kind | From |
|---|---|
| `bridge_inactive` | Connection refused: Synapt is not running |
| `synapt_unsupported` | `404` or `405` without a JSON error body: the local Synapt is older than 0.7.0 |
| `peer_not_found` | `peer_not_found`, or an invalid `peer_id` |
| `not_shared` | `not_shared`, or a `403` without an error field |
| `peer_clipboard_unavailable` | `peer_clipboard_unavailable` |
| `peer_unsupported` | `peer_unsupported` |
| `peer_timeout` | `peer_timeout`, a `504` without an error field, or SynaptClip's own timeout |
| `other` | `peer_request_failed`, an unknown error, or an unreadable response |

SynaptClip keeps the last successful response per peer in memory only, for at most 8 peers, so it can show it with its `fetched_at` while the device is offline. A failure keeps the cached response, except `not_shared`, which removes it at once. Everything is cleared when SynaptClip quits. Nothing from another device is written to SynaptClip's database, files or logs. Copying a clip from that list uses the cached text: a clip with `content_truncated: true` is refused, because the copy would be incomplete. The copy is an ordinary clipboard change, so SynaptClip records it in local history like any copy the user makes.

Synapt answers `peer_not_found` both for a device that is offline and for one that is no longer trusted, so SynaptClip cannot tell them apart: the cached list of an un-paired device stays visible until a later request answers `not_shared` or SynaptClip quits.

---

## Port Summary

| App | Port | Direction | Purpose |
|---|---|---|---|
| Synapt | 57321 | SynaptClip calls Synapt | Main integration API, including a peer's clips (0.7.0) |
| SynaptClip | 57322 | Synapt calls SynaptClip | Incoming clip delivery; clip list and copy (0.7.0) |

Both ports are loopback only (`127.0.0.1`). Neither is exposed to the LAN.

---

## Error Response Format

All error responses use this shape:

```json
{
  "api_version": "1",
  "error": "peer_not_found",
  "message": "No peer with the given ID was found in the current session."
}
```

| Field | Description |
|---|---|
| error | Machine-readable error code, snake_case |
| message | Human-readable description for logging |

---

## SynaptClip Integration Checklist

For SynaptClip developers implementing the Synapt bridge (`src-tauri/src/synapt/bridge.rs`):

**Startup**
- Poll `GET /v1/health` on app start with a 2-second timeout
- If successful, mark bridge as active and enable integration UI
- If failed, mark bridge as inactive, hide integration UI, no error shown to user

**Periodic health check**
- Poll `GET /v1/health` every 10 seconds
- If status changes from active to inactive, hide integration UI gracefully
- If status changes from inactive to active, enable integration UI without restart

**Fetching peers**
- Call `GET /v1/peers` when the panel opens and bridge is active
- Cache the result for the duration of the panel session
- Do not poll continuously — fetch on demand

**Sending a clip**
- Call `POST /v1/clips/send` with the peer ID and clip content
- Show a brief "Sent" confirmation in the UI on 202 response
- On 404, refresh peer list and show "Device no longer available"
- On other errors, show "Transfer failed" without crashing

**Receiving clips**
- Start the listener on `127.0.0.1:57322` when the app launches
- Always start the listener regardless of whether Synapt is detected — Synapt may start later
- On receiving a clip, store it in the local SQLite database as a normal clip with `source_app = "synapt"` and the sender name noted
- Optionally show a system notification: "Clip received from [sender name]"

---

## Mocking the API for Development

SynaptClip developers can develop and test the bridge without Synapt running by using a mock server.

A minimal mock can be run with any HTTP server. Example using Python:

```python
# mock_synapt.py
from http.server import HTTPServer, BaseHTTPRequestHandler
import json

class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/v1/health":
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({
                "api_version": "1",
                "synapt_version": "0.5.0",
                "status": "ok"
            }).encode())

        elif self.path == "/v1/peers":
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({
                "api_version": "1",
                "peers": [
                    {
                        "id": "mock-peer-001",
                        "name": "mock-device",
                        "ip": "192.168.1.99",
                        "port": 54321,
                        "online": True,
                        "last_seen": "2025-03-14T10:00:00Z"
                    }
                ]
            }).encode())

    def do_POST(self):
        if self.path == "/v1/clips/send":
            length = int(self.headers["Content-Length"])
            body = json.loads(self.rfile.read(length))
            print(f"[mock] send clip to {body['peer_id']}: {body['content'][:60]}")
            self.send_response(202)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({
                "api_version": "1",
                "transfer_id": "mock-transfer-001",
                "status": "queued"
            }).encode())

    def log_message(self, format, *args):
        pass  # suppress default logging

HTTPServer(("127.0.0.1", 57321), Handler).serve_forever()
```

Run with `python mock_synapt.py` before launching SynaptClip during development.

---

## Future Versions (Post v1)

These are not part of the v1 contract. They are listed here so both teams are aware of planned direction.

| Feature | Notes |
|---|---|
| Image clip transfer | Requires binary transfer, not just JSON text |
| Transfer status polling | `GET /v1/transfers/{id}` for progress |
| Peer authentication | Shared secret or pairing flow |
| Multiple clip batch send | Send several clips at once |
| Clipboard sync mode | Automatic sync without manual send |