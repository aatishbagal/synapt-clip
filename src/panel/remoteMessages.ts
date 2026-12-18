// Wording and small decisions for the remote clipboard view, free of React.
import type { ClipSummary, RemoteClipError, RemoteClipErrorKind } from "../types/remote.ts";

const KINDS: readonly RemoteClipErrorKind[] = [
  "bridge_inactive",
  "synapt_unsupported",
  "peer_not_found",
  "not_shared",
  "peer_clipboard_unavailable",
  "peer_unsupported",
  "peer_timeout",
  "no_snapshot",
  "clip_not_found",
  "content_truncated",
  "clipboard_failed",
  "other",
];

/** The typed kind of an error from the remote commands, or "other". */
export function remoteErrorKind(error: unknown): RemoteClipErrorKind {
  if (typeof error === "object" && error !== null) {
    const kind = (error as Partial<RemoteClipError>).kind;
    if (typeof kind === "string" && (KINDS as readonly string[]).includes(kind)) {
      return kind as RemoteClipErrorKind;
    }
  }
  return "other";
}

/** Plain wording for a failed fetch, naming the device and the next step. */
export function browseErrorMessage(kind: RemoteClipErrorKind, device: string): string {
  switch (kind) {
    case "bridge_inactive":
      return "Synapt is not running. Open Synapt on this device and try again.";
    case "synapt_unsupported":
      return "This version of Synapt does not support this. Update Synapt.";
    case "peer_not_found":
      return `${device} is offline or no longer paired. Check that it is awake and on the same network.`;
    case "not_shared":
      return `${device} has not shared its clipboard with this device. On that device open Synapt, Settings, Trusted Devices, and turn on Share clipboard.`;
    case "peer_clipboard_unavailable":
      return `SynaptClip is not running on ${device}. Open SynaptClip there and try again.`;
    case "peer_unsupported":
      return `${device} runs a version that cannot share its clipboard. Update Synapt and SynaptClip on that device.`;
    case "peer_timeout":
      return `${device} did not answer. Try again.`;
    default:
      return `Could not get the clipboard of ${device}. Try again.`;
  }
}

/** Plain wording for a failed copy from the list. */
export function copyErrorMessage(kind: RemoteClipErrorKind): string {
  switch (kind) {
    case "content_truncated":
      return "This clip is too long to copy from another device.";
    case "clip_not_found":
    case "no_snapshot":
      return "That clip is no longer in the list. Refresh and try again.";
    case "clipboard_failed":
      return "Could not put the clip on the clipboard. Try again.";
    default:
      return "Could not copy the clip. Try again.";
  }
}

/** Whether a failed fetch means the device has stopped sharing, so the list must go. */
export function clearsList(kind: RemoteClipErrorKind): boolean {
  return kind === "not_shared";
}

/** "just now", "5 minutes ago", for a timestamp `now` is compared with. */
export function relativeFrom(iso: string, now: number): string {
  // A timestamp without a zone is UTC, as the clip list reads it.
  const zoned = /(Z|[+-]\d{2}:?\d{2})$/.test(iso) ? iso : `${iso}Z`;
  const then = new Date(zoned).getTime();
  if (Number.isNaN(then)) return "at an unknown time";
  // A device clock a little ahead reads as just now, never as the future.
  const seconds = Math.max(0, Math.floor((now - then) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return minutes === 1 ? "1 minute ago" : `${minutes} minutes ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours === 1 ? "1 hour ago" : `${hours} hours ago`;
  const days = Math.floor(hours / 24);
  return days === 1 ? "yesterday" : `${days} days ago`;
}

/** "Last updated 5 minutes ago". */
export function lastUpdatedText(fetchedAt: string, now: number): string {
  return `Last updated ${relativeFrom(fetchedAt, now)}`;
}

/** "Device is offline. Showing the list from 5 minutes ago." */
export function offlineText(fetchedAt: string, now: number): string {
  return `Device is offline. Showing the list from ${relativeFrom(fetchedAt, now)}.`;
}

/** Clips whose text or source contains the filter, ignoring case. Never asks the device. */
export function filterClips(clips: readonly ClipSummary[], filter: string): ClipSummary[] {
  const needle = filter.trim().toLowerCase();
  if (needle === "") return [...clips];
  return clips.filter(
    (c) =>
      c.content.toLowerCase().includes(needle) ||
      (c.source_label ?? "").toLowerCase().includes(needle),
  );
}

/** The first line of a clip with runs of whitespace collapsed, for a one-line row. */
export function oneLinePreview(content: string, max = 200): string {
  const firstLine = content.split("\n", 1)[0] ?? "";
  const collapsed = firstLine.replace(/\s+/g, " ").trim();
  return collapsed.length > max ? `${collapsed.slice(0, max)}...` : collapsed;
}
