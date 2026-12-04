// Tests for the picker designs. Run with `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cellPosition, clipAreaOverflow, designFor, itemFlags, itemLabel, keyHint, keyLabel } from "./design.ts";
import type { PickerItem } from "../types/picker.ts";

function item(extra: Partial<PickerItem> = {}): PickerItem {
  return { preview: "hello", age_seconds: 5, pinned: false, received: false, code: false, ...extra };
}

test("each style has its own cell, clamp and scale", () => {
  assert.deepEqual(designFor("horizontal"), { cell: "card", previewLines: 3, scaleSelected: true });
  assert.deepEqual(designFor("vertical"), { cell: "row", previewLines: 2, scaleSelected: false });
  assert.deepEqual(designFor("grid"), { cell: "card", previewLines: 2, scaleSelected: false });
});

test("cells fill rows left to right", () => {
  assert.deepEqual(cellPosition(0, 3), { row: 1, column: 1 });
  assert.deepEqual(cellPosition(2, 3), { row: 1, column: 3 });
  assert.deepEqual(cellPosition(3, 3), { row: 2, column: 1 });
  assert.deepEqual(cellPosition(4, 5), { row: 1, column: 5 });
  assert.deepEqual(cellPosition(1, 1), { row: 2, column: 1 });
  assert.deepEqual(cellPosition(1, 0), { row: 2, column: 1 });
});

test("key labels come from the physical key", () => {
  assert.equal(keyLabel("KeyV"), "V");
  assert.equal(keyLabel("Digit1"), "1");
  assert.equal(keyLabel("Space"), "Space");
  assert.equal(keyLabel(null), null);
});

test("the hint is written from the actual keys", () => {
  const base = { forwardCode: "KeyV", shiftReverses: true, held: "held" as const, willPaste: true, count: 6 };
  assert.equal(keyHint(base), "V next, Shift back, release to paste, Esc cancel");
  assert.equal(keyHint({ ...base, shiftReverses: false }), "V next, release to paste, Esc cancel");
  assert.equal(keyHint({ ...base, willPaste: false }), "V next, Shift back, release to copy, Esc cancel");
  assert.equal(keyHint({ ...base, forwardCode: null }), "Arrows move, release to paste, Esc cancel");
  assert.equal(keyHint({ ...base, held: "unknown" }), "V next, Shift back, release to paste, Esc cancel");
  assert.equal(keyHint({ ...base, held: "released" }), "Arrows move, Enter to paste, Esc cancel");
  assert.equal(keyHint({ ...base, count: 0 }), "Esc closes");
});

test("flags and names are plain text", () => {
  assert.deepEqual(itemFlags(item({ pinned: true, received: true })), ["Pinned", "Received"]);
  assert.deepEqual(itemFlags(item()), []);
  assert.equal(itemLabel(item({ pinned: true }), "just now"), "hello, just now, Pinned");
  assert.equal(itemLabel(item({ preview: "" }), "just now"), "Empty clip, just now");
  assert.ok(itemLabel(item({ preview: "x".repeat(300) }), "").endsWith("..."));
});

test("the clip area scrolls only along an axis that does not fit", () => {
  assert.deepEqual(clipAreaOverflow({ scroll_x: false, scroll_y: false }), { overflowX: "hidden", overflowY: "hidden" });
  assert.deepEqual(clipAreaOverflow({ scroll_x: true, scroll_y: false }), { overflowX: "auto", overflowY: "hidden" });
  assert.deepEqual(clipAreaOverflow({ scroll_x: false, scroll_y: true }), { overflowX: "hidden", overflowY: "auto" });
});

test("a partial last grid row stays left aligned", () => {
  // Seven clips in three columns: the seventh starts the third row in column 1.
  assert.deepEqual(cellPosition(6, 3), { row: 3, column: 1 });
  assert.deepEqual(cellPosition(8, 3), { row: 3, column: 3 });
});
