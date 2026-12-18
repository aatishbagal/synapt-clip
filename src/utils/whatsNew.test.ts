// Tests for What's New actions. Run with `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { QUICKPASTE_TUTORIAL_ACTION, whatsNewActionLabel } from "./whatsNew.ts";

test("only the tutorial action shows a button", () => {
  assert.equal(whatsNewActionLabel(QUICKPASTE_TUTORIAL_ACTION), "See how it works");
  assert.equal(whatsNewActionLabel(undefined), null);
  assert.equal(whatsNewActionLabel(null), null);
  assert.equal(whatsNewActionLabel("something_later"), null);
});

test("a sample entry with the action shows the button; the bundled file still reads", () => {
  const sample = JSON.parse(
    '{"versions":[{"version":"0.7.0","date":null,"headline":"h","action":"quickpaste_tutorial","highlights":["a"]}]}',
  ) as { versions: { action?: string }[] };
  assert.equal(whatsNewActionLabel(sample.versions[0]?.action), "See how it works");
  const bundled = JSON.parse(readFileSync(new URL("../../whatsnew.json", import.meta.url), "utf8")) as {
    versions: { version: string; action?: string }[];
  };
  assert.ok(bundled.versions.length > 0);
  // Only 0.7.0, which introduced Quick Paste, offers the tutorial.
  for (const v of bundled.versions) {
    assert.equal(whatsNewActionLabel(v.action), v.version === "0.7.0" ? "See how it works" : null, v.version);
  }
});
