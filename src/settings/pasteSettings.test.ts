// Tests for the Panel and Paste picker settings. Run with `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  COUNT_OPTIONS,
  boolSetting,
  enterPasteCaption,
  hotkeyErrorMessage,
  parseScreen,
  pasteSupportView,
} from "./pasteSettings.ts";

const MAC_MISSING = { can_paste: false, needs_permission: true, permission_granted: false, reason: "r" };
const MAC_OK = { can_paste: true, needs_permission: true, permission_granted: true, reason: null };
const WINDOWS = { can_paste: true, needs_permission: false, permission_granted: true, reason: null };
const X11_MISSING = { can_paste: false, needs_permission: false, permission_granted: true, reason: "The XTest extension is missing." };

test("stored values map with safe defaults", () => {
  assert.equal(parseScreen("primary"), "primary");
  assert.equal(parseScreen(undefined), "cursor");
  assert.equal(parseScreen("left"), "cursor");
  assert.equal(boolSetting(true), "true");
  assert.equal(boolSetting(false), "false");
});

test("typed shortcut errors read plainly", () => {
  assert.match(hotkeyErrorMessage({ kind: "invalid", message: "x" }, true), /Control, Option or Cmd/);
  assert.match(hotkeyErrorMessage({ kind: "invalid", message: "x" }, false), /Ctrl, Alt or Super/);
  assert.match(hotkeyErrorMessage({ kind: "conflict", message: "x" }, true), /already opens the SynaptClip panel/);
  assert.match(hotkeyErrorMessage({ kind: "registration_failed", message: "x" }, true), /another app already uses/);
  assert.equal(hotkeyErrorMessage("boom", true), "Could not change the shortcut. Try again.");
});

test("paste support picks one message", () => {
  assert.deepEqual(pasteSupportView(MAC_MISSING, false), { kind: "needs_permission" });
  assert.deepEqual(pasteSupportView(MAC_OK, false), { kind: "granted" });
  assert.deepEqual(pasteSupportView(WINDOWS, false), { kind: "ok" });
  assert.match((pasteSupportView({ ...WINDOWS, can_paste: false }, true) as { text: string }).text, /^This desktop does not let apps paste/);
  assert.deepEqual(pasteSupportView(X11_MISSING, false), { kind: "limited", text: "The XTest extension is missing. Clips are only copied." });
});

test("Enter paste caption only when paste cannot work", () => {
  assert.equal(enterPasteCaption({ kind: "ok" }), null);
  assert.equal(enterPasteCaption({ kind: "granted" }), null);
  assert.match(enterPasteCaption({ kind: "needs_permission" }) ?? "", /Enter copies the clip/);
  assert.equal(enterPasteCaption({ kind: "limited", text: "Nope." }), "Nope. Enter copies the clip instead.");
});

test("clip counts offered are 3, 6 and 9", () => {
  assert.deepEqual(
    COUNT_OPTIONS.map((o) => o.value),
    ["3", "6", "9"],
  );
  assert.ok(COUNT_OPTIONS.every((o) => o.label === `${o.value} clips`));
});
