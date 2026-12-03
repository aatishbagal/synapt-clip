// Tests for the shortcut recorder's key reading. Run with `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { codeToShortcutKey, formatHotkey, readCombo, type ComboInput } from "./hotkeys.ts";

function press(code: string, mods: Partial<ComboInput> = {}): ComboInput {
  return { code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods };
}

test("a modifier plus a key is a combination", () => {
  assert.deepEqual(readCombo(press("KeyV", { ctrlKey: true, altKey: true }), true), { kind: "combo", combo: "Ctrl+Alt+V" });
  assert.deepEqual(readCombo(press("Digit1", { metaKey: true, shiftKey: true }), false), { kind: "combo", combo: "Shift+Super+1" });
});

test("Escape alone cancels, Escape with a modifier is recorded", () => {
  assert.deepEqual(readCombo(press("Escape"), true), { kind: "cancel" });
  assert.deepEqual(readCombo(press("Escape", { ctrlKey: true }), true), { kind: "combo", combo: "Ctrl+Escape" });
});

test("modifiers alone and keys alone are previews", () => {
  assert.deepEqual(readCombo(press("AltLeft", { altKey: true }), true), { kind: "preview", text: "Option + ..." });
  assert.deepEqual(readCombo(press("AltLeft", { altKey: true }), false), { kind: "preview", text: "Alt + ..." });
  assert.deepEqual(readCombo(press("KeyV"), true), { kind: "preview", text: "Hold a modifier key as well" });
  assert.deepEqual(readCombo(press("CapsLock"), true), { kind: "preview", text: "" });
});

test("codes map to plugin key names and back to readable names", () => {
  assert.equal(codeToShortcutKey("KeyV"), "V");
  assert.equal(codeToShortcutKey("ArrowUp"), "Up");
  assert.equal(codeToShortcutKey("F12"), "F12");
  assert.equal(codeToShortcutKey("IntlBackslash"), null);
  assert.equal(formatHotkey("Ctrl+Alt+V", true), "Control + Option + V");
  assert.equal(formatHotkey("Super+Shift+V", false), "Super + Shift + V");
});
