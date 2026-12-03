// Tests for the edit pane decisions. Run with `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  characterCount,
  characterCountLabel,
  isClipEditError,
  isDirty,
  leaveDecision,
  loadErrorMessage,
  saveErrorMessage,
  unchangedMessage,
} from "./editState.ts";

test("dirty means any difference from the loaded text, whitespace included", () => {
  assert.equal(isDirty("abc", "abc"), false);
  assert.equal(isDirty("abc", "abc "), true);
  assert.equal(isDirty("abc", "ab"), true);
  assert.equal(isDirty(null, "anything"), false);
});

test("leaving waits for a save, asks when dirty, and otherwise leaves", () => {
  assert.equal(leaveDecision({ dirty: false, saving: false }), "leave");
  assert.equal(leaveDecision({ dirty: true, saving: false }), "confirm");
  assert.equal(leaveDecision({ dirty: true, saving: true }), "wait");
  assert.equal(leaveDecision({ dirty: false, saving: true }), "wait");
});

test("typed errors are recognised", () => {
  assert.equal(isClipEditError({ kind: "too_large", message: "x" }), true);
  assert.equal(isClipEditError("too_large"), false);
  assert.equal(isClipEditError(null), false);
});

test("save errors use plain wording with the limit", () => {
  assert.match(saveErrorMessage({ kind: "too_large", message: "" }), /1 MB/);
  assert.match(saveErrorMessage({ kind: "empty_content", message: "" }), /empty/);
  assert.match(saveErrorMessage({ kind: "original_not_found", message: "" }), /deleted/);
  assert.equal(saveErrorMessage("boom"), "Could not save the clip. Try again.");
});

test("load errors explain a deleted clip", () => {
  assert.match(loadErrorMessage({ kind: "clip_not_found", message: "" }), /no longer exists/);
  assert.match(loadErrorMessage(new Error("x")), /Could not open/);
});

test("unchanged saves say whether the text was copied", () => {
  assert.equal(unchangedMessage(false, false), "Nothing changed, so nothing was saved.");
  assert.match(unchangedMessage(true, true), /was copied/);
  assert.match(unchangedMessage(true, false), /could not be copied/);
});

test("characters are counted as code points", () => {
  assert.equal(characterCount(""), 0);
  assert.equal(characterCount("abc"), 3);
  assert.equal(characterCount("a\u{1F600}b"), 3);
  assert.equal(characterCount("\uD800"), 1);
  assert.equal(characterCountLabel(1), "1 character");
  assert.equal(characterCountLabel(1204), "1,204 characters");
});

test("counting a 1 MB clip is fast", () => {
  const big = "x".repeat(1024 * 1024);
  const start = performance.now();
  assert.equal(characterCount(big), 1024 * 1024);
  assert.ok(performance.now() - start < 200);
});
