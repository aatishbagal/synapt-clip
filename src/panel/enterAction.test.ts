// Tests for the panel's Enter action. Run with `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseEnterAction, pasteResultMessage } from "./enterAction.ts";

test("Enter copies unless paste is stored", () => {
  assert.equal(parseEnterAction("paste"), "paste");
  assert.equal(parseEnterAction("copy"), "copy");
  assert.equal(parseEnterAction(undefined), "copy");
  assert.equal(parseEnterAction("Paste"), "copy");
});

test("a paste that only copied is never silent", () => {
  assert.equal(pasteResultMessage({ outcome: "pasted" }), null);
  assert.deepEqual(pasteResultMessage({ outcome: "copied_only", reason: "r" }), { tone: "warning", text: "r" });
  assert.deepEqual(pasteResultMessage({ outcome: "permission_required", reason: "p" }), { tone: "warning", text: "p" });
  assert.deepEqual(pasteResultMessage({ outcome: "failed", reason: "f" }), { tone: "danger", text: "f" });
});
