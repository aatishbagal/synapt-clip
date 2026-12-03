/** One clip from another device. Mirrors `synapt_core::ClipSummary`. */
export interface ClipSummary {
  /** Id on the device that owns the clip. */
  id: number;
  /** Text, cut to the sharing caps. */
  content: string;
  /** When the clip was captured, RFC 3339. */
  created_at: string;
  /** Where the clip came from on that device. */
  source_label: string | null;
  pinned: boolean;
  /** Cut by the sharing caps, so it cannot be copied. */
  content_truncated: boolean;
}

/** Another device's recent clips. Mirrors `synapt::remote::PeerSnapshot`. */
export interface PeerSnapshot {
  peer_id: string;
  device_name: string;
  /** When the device produced the list, RFC 3339. */
  fetched_at: string;
  query: string | null;
  clips: ClipSummary[];
  /** Whether clips were left out. */
  truncated: boolean;
  /** True when this came from the in-memory cache. */
  from_cache: boolean;
}

/** Mirrors `synapt::remote::RemoteClipErrorKind`. */
export type RemoteClipErrorKind =
  | "bridge_inactive"
  | "synapt_unsupported"
  | "peer_not_found"
  | "not_shared"
  | "peer_clipboard_unavailable"
  | "peer_unsupported"
  | "peer_timeout"
  | "no_snapshot"
  | "clip_not_found"
  | "content_truncated"
  | "clipboard_failed"
  | "other";

/** Mirrors `synapt::remote::RemoteClipError`. */
export interface RemoteClipError {
  kind: RemoteClipErrorKind;
  message: string;
}
