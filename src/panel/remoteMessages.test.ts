// Tests for the remote clipboard view's wording and filter. Run with `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  browseErrorMessage,
  clearsList,
  copyErrorMessage,
  filterClips,
  lastUpdatedText,
  offlineText,
  oneLinePreview,
  relativeFrom,
  remoteErrorKind,
} from "./remoteMessages.ts";
import type { ClipSummary } from "../types/remote.ts";

const NOW = Date.parse("2026-12-04T12:00:00Z");

function clip(id: number, content: string, extra: Partial<ClipSummary> = {}): ClipSummary {
  return {
    id,
    content,
    created_at: "2026-12-04T11:00:00Z",
    source_label: null,
    pinned: false,
    content_truncated: false,
    ...extra,
  };
}

test("typed kinds are read from the error, anything else is other", () => {
  assert.equal(remoteErrorKind({ kind: "not_shared", message: "x" }), "not_shared");
  assert.equal(remoteErrorKind({ kind: "made_up", message: "x" }), "other");
  assert.equal(remoteErrorKind("peer_timeout"), "other");
  assert.equal(remoteErrorKind(null), "other");
});

test("every fetch error names the device or the next step", () => {
  assert.equal(browseErrorMessage("bridge_inactive", "Mac"), "Synapt is not running. Open Synapt on this device and try again.");
  assert.equal(browseErrorMessage("synapt_unsupported", "Mac"), "This version of Synapt does not support this. Update Synapt.");
  assert.match(browseErrorMessage("not_shared", "Mac"), /^Mac has not shared its clipboard with this device\. On that device open Synapt, Settings, Trusted Devices, and turn on Share clipboard\.$/);
  assert.match(browseErrorMessage("peer_clipboard_unavailable", "Mac"), /^SynaptClip is not running on Mac/);
  assert.match(browseErrorMessage("peer_unsupported", "Mac"), /^Mac runs a version that cannot share its clipboard/);
  assert.equal(browseErrorMessage("peer_timeout", "Mac"), "Mac did not answer. Try again.");
  assert.match(browseErrorMessage("peer_not_found", "Mac"), /^Mac is offline/);
  assert.match(browseErrorMessage("other", "Mac"), /Try again\.$/);
});

test("copy errors explain truncated and missing clips", () => {
  assert.equal(copyErrorMessage("content_truncated"), "This clip is too long to copy from another device.");
  assert.match(copyErrorMessage("clip_not_found"), /Refresh/);
  assert.match(copyErrorMessage("clipboard_failed"), /clipboard/);
});

test("only not_shared clears the list", () => {
  assert.equal(clearsList("not_shared"), true);
  assert.equal(clearsList("peer_timeout"), false);
});

test("last updated and offline lines use relative time", () => {
  assert.equal(lastUpdatedText("2026-12-04T11:59:30Z", NOW), "Last updated just now");
  assert.equal(lastUpdatedText("2026-12-04T11:55:00Z", NOW), "Last updated 5 minutes ago");
  assert.equal(lastUpdatedText("2026-12-04T11:00:00Z", NOW), "Last updated 1 hour ago");
  assert.equal(lastUpdatedText("2026-12-03T10:00:00Z", NOW), "Last updated yesterday");
  assert.equal(offlineText("2026-12-04T11:58:00Z", NOW), "Device is offline. Showing the list from 2 minutes ago.");
  // A device clock ahead of this one never reads as the future.
  assert.equal(relativeFrom("2026-12-04T12:05:00Z", NOW), "just now");
  assert.equal(relativeFrom("nonsense", NOW), "at an unknown time");
  assert.equal(relativeFrom("2026-12-04T11:55:00", NOW), "5 minutes ago");
  assert.equal(relativeFrom("2026-12-04T12:55:00+01:00", NOW), "5 minutes ago");
});

test("the filter matches text and source without asking the device", () => {
  const clips = [clip(1, "Hello World"), clip(2, "other", { source_label: "Terminal" }), clip(3, "x")];
  assert.deepEqual(filterClips(clips, "world").map((c) => c.id), [1]);
  assert.deepEqual(filterClips(clips, "TERM").map((c) => c.id), [2]);
  assert.deepEqual(filterClips(clips, "  ").map((c) => c.id), [1, 2, 3]);
  assert.deepEqual(filterClips(clips, "zzz"), []);
});

test("previews are one line with whitespace collapsed", () => {
  assert.equal(oneLinePreview("  a\t b  \nsecond"), "a b");
  assert.equal(oneLinePreview("abcdef", 3), "abc...");
});
