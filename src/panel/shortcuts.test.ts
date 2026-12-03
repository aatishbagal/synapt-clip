// Tests for the shortcut guide's content. Run with `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { formatGuideHotkey, isMacPlatform, mainKey, shortcutGroups, type GuideInput } from "./shortcuts.ts";

const BASE: GuideInput = {
  mac: true,
  enterAction: "copy",
  panelHotkey: "Super+Shift+V",
  pickerHotkey: "Ctrl+Alt+V",
  pickerPastes: true,
};

function keysFor(input: GuideInput, description: string): string | undefined {
  return shortcutGroups(input)
    .flatMap((g) => g.shortcuts)
    .find((s) => s.description === description)?.keys;
}

test("modifiers use the platform's names", () => {
  assert.equal(formatGuideHotkey("Super+Shift+V", true), "Command+Shift+V");
  assert.equal(formatGuideHotkey("Super+Shift+V", false), "Super+Shift+V");
  assert.equal(formatGuideHotkey("Ctrl+Alt+V", true), "Control+Option+V");
  assert.equal(isMacPlatform("Mozilla/5.0 (Macintosh; Intel Mac OS X)"), true);
  assert.equal(isMacPlatform("Mozilla/5.0 (Windows NT 10.0)"), false);
});

test("the picker key is the last non-modifier part", () => {
  assert.equal(mainKey("Ctrl+Alt+V"), "V");
  assert.equal(mainKey("Super+Shift+Space"), "Space");
  assert.equal(mainKey("Ctrl+"), null);
});

test("the guide has the three groups in order", () => {
  assert.deepEqual(shortcutGroups(BASE).map((g) => g.title), ["Panel", "Editing", "Windows"]);
});

test("Enter follows the setting", () => {
  assert.equal(keysFor(BASE, "Copy the clip and close the panel"), "Enter");
  assert.equal(keysFor({ ...BASE, enterAction: "paste" }, "Paste the clip into the app you were using"), "Enter");
});

test("hotkeys come from settings", () => {
  assert.equal(keysFor(BASE, "Show the panel from anywhere"), "Command+Shift+V");
  assert.equal(keysFor(BASE, "Open the paste picker"), "Control+Option+V");
  assert.equal(keysFor({ ...BASE, panelHotkey: null }, "Show the panel from anywhere"), "Not set");
  assert.equal(keysFor({ ...BASE, mac: false }, "Save as a new clip and copy it"), "Ctrl+Enter");
});

test("picker cycling is written from its shortcut", () => {
  assert.equal(keysFor(BASE, "Next clip in the picker, while holding the other keys"), "V");
  assert.equal(keysFor(BASE, "Previous clip in the picker"), "Shift+V");
  // A shortcut that uses Shift cannot also use it to go back.
  assert.equal(keysFor({ ...BASE, pickerHotkey: "Ctrl+Shift+V" }, "Previous clip in the picker"), undefined);
  assert.equal(keysFor({ ...BASE, pickerPastes: false }, "Copy the highlighted clip"), "Release the keys / Enter");
});

test("no entry is empty", () => {
  for (const s of shortcutGroups(BASE).flatMap((g) => g.shortcuts)) {
    assert.ok(s.description.length > 0 && s.keys.length > 0);
  }
});
