// Reading a shortcut from key presses, shared by the panel and paste picker
// recorders in Settings. Free of React so it can be tested
// (src/settings/hotkeys.test.ts).
//
// KeyboardEvent.code values, unlike event.key, are unaffected by which
// modifiers are held. This matters on macOS, where holding Option rewrites
// event.key: Option+V reports "\u221a" rather than "V", so a recorder that reads
// event.key stores a combination the OS can never register.

/** How long a recorder stays open with no key pressed before it gives the
 * global shortcuts back. They do nothing while recording, so this bounds how
 * long an abandoned recorder can leave them inert. */
export const RECORDING_TIMEOUT_MS = 15000;

const MODIFIER_CODES = new Set([
  "ControlLeft",
  "ControlRight",
  "AltLeft",
  "AltRight",
  "ShiftLeft",
  "ShiftRight",
  "MetaLeft",
  "MetaRight",
  "CapsLock",
  "NumLock",
  "ScrollLock",
]);

const NAMED_KEY_CODES = new Set([
  "Space",
  "Escape",
  "Enter",
  "Tab",
  "Backspace",
  "Delete",
  "Insert",
  "Home",
  "End",
  "PageUp",
  "PageDown",
  "Minus",
  "Equal",
  "Comma",
  "Period",
  "Slash",
  "Backslash",
  "Semicolon",
  "Quote",
  "Backquote",
  "BracketLeft",
  "BracketRight",
]);

// Translate a KeyboardEvent.code into a key name the Tauri global shortcut
// parser accepts. Returns null for codes that cannot terminate a combination.
export function codeToShortcutKey(code: string): string | null {
  if (code.startsWith("Key")) return code.slice(3);
  if (code.startsWith("Digit")) return code.slice(5);
  if (code.startsWith("Arrow")) return code.slice(5);
  if (/^F\d{1,2}$/.test(code)) return code;
  if (code.startsWith("Numpad")) return code;
  if (NAMED_KEY_CODES.has(code)) return code;
  return null;
}

// Stored combinations use the plugin's names (Ctrl, Alt, Shift, Super). macOS
// users expect to read them back as the glyph-free names Apple uses.
export function formatHotkey(combo: string, isMac: boolean): string {
  return combo
    .split("+")
    .map((part) => {
      const token = part.trim();
      if (!isMac) return token;
      if (token === "Super") return "Cmd";
      if (token === "Alt") return "Option";
      if (token === "Ctrl") return "Control";
      return token;
    })
    .join(" + ");
}

/** The parts of a key press the recorder reads. */
export interface ComboInput {
  code: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

/** What one key press means to a recorder. */
export type ComboStep =
  /** Escape with nothing held: stop recording and keep the old shortcut. */
  | { kind: "cancel" }
  /** Not finished yet: show `text` (empty clears the preview). */
  | { kind: "preview"; text: string }
  /** A complete combination, spelled as the shortcut plugin stores it. */
  | { kind: "combo"; combo: string };

/** Turn one key press into a recorder step. */
export function readCombo(input: ComboInput, isMac: boolean): ComboStep {
  const stored: string[] = [];
  const shown: string[] = [];
  if (input.ctrlKey) {
    stored.push("Ctrl");
    shown.push(isMac ? "Control" : "Ctrl");
  }
  if (input.altKey) {
    stored.push("Alt");
    shown.push(isMac ? "Option" : "Alt");
  }
  if (input.shiftKey) {
    stored.push("Shift");
    shown.push("Shift");
  }
  if (input.metaKey) {
    stored.push("Super");
    shown.push(isMac ? "Cmd" : "Super");
  }

  if (input.code === "Escape" && stored.length === 0) return { kind: "cancel" };

  const key = MODIFIER_CODES.has(input.code) ? null : codeToShortcutKey(input.code);

  // Only modifiers are down so far. Show them so the user can see the
  // recorder responding, but wait for a key that can end the combination.
  if (key === null) {
    return { kind: "preview", text: shown.length > 0 ? `${shown.join(" + ")} + ...` : "" };
  }
  if (stored.length === 0) return { kind: "preview", text: "Hold a modifier key as well" };
  return { kind: "combo", combo: [...stored, key].join("+") };
}
